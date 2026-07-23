"""Entra ID (Azure AD) bearer token validation for inbound calls.

Only the Copilot Studio custom connector — authenticating with a
client-credentials token issued for this backend's App Registration — may
call the protected endpoints. There is no anonymous access and no shared
secret embedded in any client.
"""
from __future__ import annotations

import logging
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import Settings, get_settings

logger = logging.getLogger("podcast_studio.auth")

_bearer_scheme = HTTPBearer(auto_error=False)


@lru_cache
def _jwks_client_for(tenant_id: str) -> jwt.PyJWKClient:
    jwks_uri = f"https://login.microsoftonline.com/{tenant_id}/discovery/v2.0/keys"
    return jwt.PyJWKClient(jwks_uri)


def _decode_and_validate(token: str, settings: Settings) -> dict:
    jwks_client = _jwks_client_for(settings.azure_tenant_id)
    signing_key = jwks_client.get_signing_key_from_jwt(token)
    claims = jwt.decode(
        token,
        signing_key.key,
        algorithms=["RS256"],
        audience=settings.backend_app_client_id,
        issuer=f"https://login.microsoftonline.com/{settings.azure_tenant_id}/v2.0",
        options={"require": ["exp", "iat", "aud", "iss"]},
    )
    return claims


async def require_connector_auth(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    settings: Settings = Depends(get_settings),
) -> dict:
    """FastAPI dependency enforcing a valid Entra token on protected routes."""
    if settings.disable_auth:
        # Local dev / unit tests only — never set in production configuration.
        return {"sub": "local-dev"}

    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        return _decode_and_validate(credentials.credentials, settings)
    except jwt.PyJWTError as exc:
        logger.warning("Rejected invalid bearer token: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
