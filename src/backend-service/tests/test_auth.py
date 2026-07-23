import asyncio

import pytest
from fastapi import HTTPException

from app.auth import require_connector_auth
from app.config import Settings


def _protected_settings() -> Settings:
    return Settings(
        disable_auth=False,
        azure_tenant_id="00000000-0000-0000-0000-000000000000",
        backend_app_client_id="11111111-1111-1111-1111-111111111111",
        speech_key="k",
        storage_account_url="https://example.blob.core.windows.net",
    )


def test_require_connector_auth_rejects_missing_token():
    settings = _protected_settings()
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(require_connector_auth(credentials=None, settings=settings))
    assert exc_info.value.status_code == 401


def test_require_connector_auth_rejects_malformed_token():
    from fastapi.security import HTTPAuthorizationCredentials

    settings = _protected_settings()
    bad_credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials="not-a-jwt")
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(require_connector_auth(credentials=bad_credentials, settings=settings))
    assert exc_info.value.status_code == 401


def test_require_connector_auth_bypassed_when_disabled():
    settings = Settings(disable_auth=True)
    result = asyncio.run(require_connector_auth(credentials=None, settings=settings))
    assert result == {"sub": "local-dev"}
