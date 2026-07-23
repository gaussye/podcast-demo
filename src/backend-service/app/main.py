"""FastAPI application entry point."""
from __future__ import annotations

import logging

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from .auth import require_connector_auth
from .config import Settings, get_settings
from .extraction import extract_text
from .jobs import InMemoryJobStore, entity_to_status, get_or_create_job, run_synthesis_job
from .models import ExtractResponse, JobStatus, SynthesizeRequest
from .security import ValidationError, new_storage_key, sanitize_filename, validate_extension, validate_size

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("podcast_studio")

app = FastAPI(title="Podcast Studio Backend Service", version="1.0.0")

# Lazily constructed singletons so importing this module (e.g. in tests) never
# requires live Azure credentials/network access unless the storage-backed
# endpoints are actually exercised.
_state: dict = {"job_store": None, "blob_store": None}


def get_job_store(settings: Settings = Depends(get_settings)):
    if _state["job_store"] is None:
        if settings.storage_table_url:
            from .storage import JobStore

            _state["job_store"] = JobStore(settings)
        else:
            _state["job_store"] = InMemoryJobStore()
    return _state["job_store"]


def get_blob_store(settings: Settings = Depends(get_settings)):
    if _state["blob_store"] is None:
        from .storage import BlobStore

        _state["blob_store"] = BlobStore(settings)
    return _state["blob_store"]


@app.get("/healthz")
def healthz():
    """Liveness probe — intentionally has no auth and no external dependency
    checks so it stays fast and reliable for the Container Apps probe."""
    return {"status": "ok"}


@app.get("/ready")
def ready(settings: Settings = Depends(get_settings)):
    """Readiness probe — verifies required configuration is present."""
    missing = []
    if not settings.speech_key:
        missing.append("speech_key")
    if not settings.storage_account_url:
        missing.append("storage_account_url")
    if missing:
        return JSONResponse(
            status_code=503, content={"status": "not-ready", "missing": missing}
        )
    return {"status": "ready"}


@app.post("/extract", response_model=ExtractResponse)
async def extract(
    file: UploadFile,
    settings: Settings = Depends(get_settings),
    blob_store=Depends(get_blob_store),
    _claims: dict = Depends(require_connector_auth),
):
    filename = sanitize_filename(file.filename or "upload")
    extension = validate_extension(filename, settings.allowed_extensions)

    content = await file.read()
    validate_size(len(content), settings.max_upload_mb)

    # Persist the original document privately (lifecycle-managed container,
    # see infra/modules/storage.bicep) purely for audit/troubleshooting —
    # never made public, never re-read as anything but inert bytes.
    storage_key = new_storage_key(filename)
    try:
        blob_store.upload(
            settings.documents_container, storage_key, content, "application/octet-stream"
        )
    except Exception:  # noqa: BLE001 - storage hiccups must not block extraction
        logger.exception("Failed to persist uploaded document %s", storage_key)

    return extract_text(filename, extension, content)


@app.post("/synthesize", response_model=JobStatus)
def synthesize(
    request: SynthesizeRequest,
    background_tasks: BackgroundTasks,
    settings: Settings = Depends(get_settings),
    job_store=Depends(get_job_store),
    blob_store=Depends(get_blob_store),
    _claims: dict = Depends(require_connector_auth),
):
    job_id, created = get_or_create_job(job_store, request.idempotency_key)
    if created:
        background_tasks.add_task(
            run_synthesis_job, job_store, blob_store, settings, job_id, request
        )
    entity = job_store.get(job_id)
    return entity_to_status(entity)


@app.get("/jobs/{job_id}", response_model=JobStatus)
def get_job(
    job_id: str,
    job_store=Depends(get_job_store),
    _claims: dict = Depends(require_connector_auth),
):
    entity = job_store.get(job_id)
    if entity is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return entity_to_status(entity)


@app.exception_handler(ValidationError)
async def validation_error_handler(request, exc: ValidationError):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
