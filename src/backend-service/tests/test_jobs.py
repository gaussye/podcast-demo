from unittest.mock import patch

from app.config import get_settings
from app.jobs import InMemoryJobStore, entity_to_status, get_or_create_job, run_synthesis_job
from app.models import ScriptTurn, SynthesizeRequest


def test_get_or_create_job_is_idempotent():
    repo = InMemoryJobStore()
    job_id_1, created_1 = get_or_create_job(repo, "key-1")
    job_id_2, created_2 = get_or_create_job(repo, "key-1")

    assert created_1 is True
    assert created_2 is False
    assert job_id_1 == job_id_2


def test_get_or_create_job_different_keys_create_different_jobs():
    repo = InMemoryJobStore()
    job_id_1, _ = get_or_create_job(repo, "key-a")
    job_id_2, _ = get_or_create_job(repo, "key-b")
    assert job_id_1 != job_id_2


def test_entity_to_status_maps_fields():
    entity = {
        "RowKey": "abc",
        "Status": "succeeded",
        "ProgressPercent": 100,
        "AudioUrl": "https://example/blob?sig=xyz",
        "Error": "",
    }
    status = entity_to_status(entity)
    assert status.job_id == "abc"
    assert status.status == "succeeded"
    assert status.progress_percent == 100
    assert status.audio_url == "https://example/blob?sig=xyz"
    assert status.error is None


def test_run_synthesis_job_success_updates_job_and_uploads_audio():
    repo = InMemoryJobStore()
    job_id, _ = get_or_create_job(repo, "key-success")
    settings = get_settings()

    request = SynthesizeRequest(
        idempotency_key="key-success",
        turns=[
            ScriptTurn(speaker="host", text="欢迎收听。"),
            ScriptTurn(speaker="guest", text="很高兴参与。"),
        ],
        host_voice="zh-CN-YunjianNeural",
        guest_voice="zh-CN-XiaochenNeural",
        target_minutes=5,
    )

    class FakeBlobStore:
        def __init__(self):
            self.uploaded = None

        def upload(self, container, blob_name, content, content_type):
            self.uploaded = (container, blob_name, content, content_type)

        def generate_download_url(self, container, blob_name):
            return f"https://example.blob.core.windows.net/{container}/{blob_name}?sas=fake"

    blob_store = FakeBlobStore()

    with patch("app.jobs.synthesize_ssml", return_value=b"fake-mp3-audio"):
        run_synthesis_job(repo, blob_store, settings, job_id, request)

    final = repo.get(job_id)
    assert final["Status"] == "succeeded"
    assert final["ProgressPercent"] == 100
    assert final["AudioUrl"].endswith(".mp3?sas=fake")
    assert blob_store.uploaded is not None


def test_run_synthesis_job_failure_marks_job_failed():
    repo = InMemoryJobStore()
    job_id, _ = get_or_create_job(repo, "key-fail")
    settings = get_settings()

    request = SynthesizeRequest(
        idempotency_key="key-fail",
        turns=[ScriptTurn(speaker="host", text="会失败的一句。")],
        host_voice="zh-CN-YunjianNeural",
        guest_voice="zh-CN-XiaochenNeural",
        target_minutes=5,
    )

    class FakeBlobStore:
        def upload(self, *args, **kwargs):
            raise RuntimeError("upload not reached")

        def generate_download_url(self, *args, **kwargs):
            raise RuntimeError("not reached")

    with patch("app.jobs.synthesize_ssml", side_effect=RuntimeError("speech service unavailable")):
        run_synthesis_job(repo, FakeBlobStore(), settings, job_id, request)

    final = repo.get(job_id)
    assert final["Status"] == "failed"
    assert "speech service unavailable" in final["Error"]
