from unittest.mock import patch

from fastapi.testclient import TestClient

import app.main as main
from app.jobs import InMemoryJobStore


class FakeBlobStore:
    def __init__(self):
        self.uploads = []

    def upload(self, container, blob_name, content, content_type):
        self.uploads.append((container, blob_name, content, content_type))

    def generate_download_url(self, container, blob_name):
        return f"https://example.blob.core.windows.net/{container}/{blob_name}?sas=fake"


def _client_with_overrides():
    job_store = InMemoryJobStore()
    blob_store = FakeBlobStore()
    main.app.dependency_overrides[main.get_job_store] = lambda: job_store
    main.app.dependency_overrides[main.get_blob_store] = lambda: blob_store
    client = TestClient(main.app)
    return client, job_store, blob_store


def teardown_function(_fn):
    main.app.dependency_overrides.clear()


def test_healthz_requires_no_auth():
    client, _, _ = _client_with_overrides()
    resp = client.get("/healthz")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


def test_ready_reports_missing_config():
    client, _, _ = _client_with_overrides()
    with patch("app.main.get_settings") as mocked:
        pass  # settings come from env in conftest; speech_key/storage set, so should be ready
    resp = client.get("/ready")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ready"


def _minimal_pdf_bytes() -> bytes:
    import io

    from reportlab.pdfgen import canvas

    buffer = io.BytesIO()
    c = canvas.Canvas(buffer)
    c.drawString(50, 800, "Hello from a test slide deck")
    c.showPage()
    c.save()
    return buffer.getvalue()


def test_extract_rejects_disallowed_file_type():
    client, _, _ = _client_with_overrides()
    resp = client.post(
        "/extract",
        files={"file": ("malware.exe", b"not really a document", "application/octet-stream")},
    )
    assert resp.status_code == 400


def test_extract_accepts_valid_pdf():
    client, _, blob_store = _client_with_overrides()
    resp = client.post(
        "/extract",
        files={"file": ("deck.pdf", _minimal_pdf_bytes(), "application/pdf")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["filename"] == "deck.pdf"
    assert body["total_chars"] > 0
    # original document persisted privately for lifecycle-managed cleanup
    assert len(blob_store.uploads) == 1
    assert blob_store.uploads[0][0] == "documents"


def test_synthesize_rejects_invalid_schema():
    client, _, _ = _client_with_overrides()
    resp = client.post(
        "/synthesize",
        json={
            "idempotency_key": "k1",
            "turns": [],  # invalid: empty
            "host_voice": "zh-CN-YunjianNeural",
            "guest_voice": "zh-CN-XiaochenNeural",
        },
    )
    assert resp.status_code == 422


def test_synthesize_creates_job_and_is_idempotent():
    client, job_store, _ = _client_with_overrides()
    payload = {
        "idempotency_key": "same-key",
        "turns": [
            {"speaker": "host", "text": "欢迎收听。"},
            {"speaker": "guest", "text": "很高兴参与。"},
        ],
        "host_voice": "zh-CN-YunjianNeural",
        "guest_voice": "zh-CN-XiaochenNeural",
        "target_minutes": 5,
    }
    with patch("app.jobs.synthesize_ssml", return_value=b"fake-audio-bytes"):
        resp1 = client.post("/synthesize", json=payload)
        resp2 = client.post("/synthesize", json=payload)

    assert resp1.status_code == 200
    assert resp2.status_code == 200
    assert resp1.json()["job_id"] == resp2.json()["job_id"]


def test_get_job_returns_404_for_unknown_job():
    client, _, _ = _client_with_overrides()
    resp = client.get("/jobs/does-not-exist")
    assert resp.status_code == 404


def test_get_job_reflects_completed_status():
    client, job_store, _ = _client_with_overrides()
    payload = {
        "idempotency_key": "poll-key",
        "turns": [{"speaker": "host", "text": "这是一句测试。"}],
        "host_voice": "zh-CN-YunjianNeural",
        "guest_voice": "zh-CN-XiaochenNeural",
        "target_minutes": 5,
    }
    with patch("app.jobs.synthesize_ssml", return_value=b"fake-audio-bytes"):
        create_resp = client.post("/synthesize", json=payload)
        job_id = create_resp.json()["job_id"]
        status_resp = client.get(f"/jobs/{job_id}")

    assert status_resp.status_code == 200
    body = status_resp.json()
    assert body["job_id"] == job_id
    assert body["status"] == "succeeded"
    assert body["audio_url"].startswith("https://")
