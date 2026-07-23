"""Job orchestration for asynchronous audio synthesis.

The MVP intentionally runs synthesis as an in-process FastAPI background task
rather than a separate queue-driven worker (the earlier, larger Container
Apps architecture had a queue/worker split; this smaller backend-only scope
does not need it — see `.azure/deployment-plan.md`). Job state is still
persisted to Azure Table Storage so `/jobs/{id}` reflects true progress and
idempotent re-submission is safe even if the process restarts mid-flight.
"""
from __future__ import annotations

import logging
import threading
import uuid
from typing import Protocol

from .config import Settings
from .models import JobStatus, SynthesizeRequest
from .speech import build_ssml_chunks, concatenate_mp3, synthesize_ssml

logger = logging.getLogger("podcast_studio.jobs")


class JobRepository(Protocol):
    def find_by_idempotency_key(self, idempotency_key: str) -> dict | None: ...

    def create(self, job_id: str, idempotency_key: str) -> dict: ...

    def update(self, job_id: str, **fields) -> None: ...

    def get(self, job_id: str) -> dict | None: ...


class InMemoryJobStore:
    """Fallback job store for local development and unit tests — not used in
    production, where Azure Table Storage (see storage.JobStore) is used so
    state survives process restarts."""

    def __init__(self) -> None:
        self._by_id: dict[str, dict] = {}
        self._by_key: dict[str, str] = {}
        self._lock = threading.Lock()

    def find_by_idempotency_key(self, idempotency_key: str) -> dict | None:
        with self._lock:
            job_id = self._by_key.get(idempotency_key)
            return dict(self._by_id[job_id]) if job_id else None

    def create(self, job_id: str, idempotency_key: str) -> dict:
        entity = {
            "PartitionKey": "job",
            "RowKey": job_id,
            "IdempotencyKey": idempotency_key,
            "Status": "queued",
            "ProgressPercent": 0,
            "AudioUrl": "",
            "Error": "",
        }
        with self._lock:
            self._by_id[job_id] = entity
            self._by_key[idempotency_key] = job_id
        return dict(entity)

    def update(self, job_id: str, **fields) -> None:
        with self._lock:
            if job_id in self._by_id:
                self._by_id[job_id].update(fields)

    def get(self, job_id: str) -> dict | None:
        with self._lock:
            entity = self._by_id.get(job_id)
            return dict(entity) if entity else None


def entity_to_status(entity: dict) -> JobStatus:
    return JobStatus(
        job_id=entity["RowKey"],
        status=entity.get("Status", "queued"),
        progress_percent=int(entity.get("ProgressPercent", 0) or 0),
        audio_url=entity.get("AudioUrl") or None,
        error=entity.get("Error") or None,
    )


def get_or_create_job(repo: JobRepository, idempotency_key: str) -> tuple[str, bool]:
    """Return (job_id, created). If a job already exists for this
    idempotency key, it is returned unchanged so retried requests never
    trigger duplicate synthesis work."""
    existing = repo.find_by_idempotency_key(idempotency_key)
    if existing is not None:
        return existing["RowKey"], False
    job_id = uuid.uuid4().hex
    repo.create(job_id, idempotency_key)
    return job_id, True


def run_synthesis_job(
    repo: JobRepository,
    blob_store,
    settings: Settings,
    job_id: str,
    request: SynthesizeRequest,
) -> None:
    """Executes the full pipeline: SSML chunking -> per-chunk synthesis ->
    MP3 concatenation -> private blob upload -> short-lived SAS -> job
    completion. Designed to run inside a FastAPI BackgroundTask."""
    try:
        repo.update(job_id, Status="processing", ProgressPercent=5)

        chunks = build_ssml_chunks(
            turns=request.turns,
            host_voice=request.host_voice,
            guest_voice=request.guest_voice,
            char_budget=settings.ssml_chunk_char_budget,
        )
        if not chunks:
            raise ValueError("No SSML chunks produced from an empty script.")

        audio_chunks: list[bytes] = []
        for i, chunk in enumerate(chunks):
            audio_chunks.append(
                synthesize_ssml(chunk.ssml, settings.speech_key, settings.speech_region)
            )
            progress = 5 + int(80 * (i + 1) / len(chunks))
            repo.update(job_id, ProgressPercent=progress)

        final_mp3 = concatenate_mp3(audio_chunks)

        blob_name = f"{job_id}.mp3"
        blob_store.upload(settings.audio_container, blob_name, final_mp3, "audio/mpeg")
        audio_url = blob_store.generate_download_url(settings.audio_container, blob_name)

        repo.update(job_id, Status="succeeded", ProgressPercent=100, AudioUrl=audio_url)
    except Exception as exc:  # noqa: BLE001 - job errors must be captured, not raised into a background thread
        logger.exception("Synthesis job %s failed", job_id)
        repo.update(job_id, Status="failed", Error=str(exc))
