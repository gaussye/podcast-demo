import os
import sys

# Ensure /extract and /synthesize don't require real Azure AD tokens or live
# Azure resources during the unit test run.
os.environ.setdefault("DISABLE_AUTH", "true")
os.environ.setdefault("SPEECH_KEY", "test-speech-key")
os.environ.setdefault("SPEECH_REGION", "eastus2")
os.environ.setdefault("STORAGE_ACCOUNT_URL", "https://example.blob.core.windows.net")
os.environ.setdefault("STORAGE_TABLE_URL", "")  # forces in-memory job store in tests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest  # noqa: E402

from app.config import get_settings  # noqa: E402


@pytest.fixture(autouse=True)
def _clear_settings_cache():
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()
