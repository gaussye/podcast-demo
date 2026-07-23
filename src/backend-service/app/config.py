"""Application configuration loaded from environment variables.

No secrets are hardcoded. In production, ``AZURE_SPEECH_KEY`` is injected as a
Container Apps *secret* environment variable (backed by the platform's secret
store), and storage access uses managed identity rather than account keys.
"""
from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    # --- Azure AD (Entra) auth for the custom connector ---
    azure_tenant_id: str = ""
    backend_app_client_id: str = ""
    # When true, auth is skipped — ONLY for local dev/tests, never in production.
    disable_auth: bool = False

    # --- Storage ---
    storage_account_url: str = ""  # e.g. https://<account>.blob.core.windows.net
    storage_table_url: str = ""  # e.g. https://<account>.table.core.windows.net
    documents_container: str = "documents"
    audio_container: str = "audio"
    jobs_table: str = "jobs"
    sas_expiry_minutes: int = 30
    # Storage-managed-identity client id for user-assigned identity (optional).
    storage_identity_client_id: str = ""

    # --- Azure AI Speech ---
    speech_key: str = ""
    speech_region: str = "eastus2"
    allowed_voices: tuple[str, ...] = (
        "zh-CN-YunjianNeural",
        "zh-CN-XiaochenNeural",
        "zh-CN-XiaoxiaoNeural",
        "zh-CN-YunxiNeural",
        "zh-CN-YunyangNeural",
        "zh-CN-XiaoyiNeural",
    )

    # --- Upload limits ---
    max_upload_mb: int = 20
    allowed_extensions: tuple[str, ...] = (".pdf", ".pptx")

    # --- Script / synthesis limits ---
    max_turns: int = 400
    max_turn_chars: int = 2000
    max_total_script_chars: int = 200_000
    ssml_chunk_char_budget: int = 3000  # keeps well under Speech SSML size limits


@lru_cache
def get_settings() -> Settings:
    return Settings()
