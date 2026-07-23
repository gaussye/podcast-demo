import pytest

from app.security import (
    ValidationError,
    escape_xml_text,
    new_storage_key,
    sanitize_filename,
    validate_extension,
    validate_size,
)


def test_sanitize_filename_strips_path_components():
    assert sanitize_filename("../../etc/passwd") == "passwd"
    assert sanitize_filename("C:\\Users\\evil\\file.pdf") == "file.pdf"


def test_sanitize_filename_strips_unsafe_characters():
    assert sanitize_filename("my report (final)!.pptx") == "my_report_final_.pptx"


def test_sanitize_filename_falls_back_when_empty():
    assert sanitize_filename("") == "upload"
    assert sanitize_filename("////") == "upload"


def test_validate_extension_accepts_allowed():
    assert validate_extension("deck.pptx", (".pdf", ".pptx")) == ".pptx"


def test_validate_extension_rejects_disallowed():
    with pytest.raises(ValidationError):
        validate_extension("script.exe", (".pdf", ".pptx"))


def test_validate_size_rejects_empty():
    with pytest.raises(ValidationError):
        validate_size(0, 20)


def test_validate_size_rejects_oversized():
    with pytest.raises(ValidationError):
        validate_size(21 * 1024 * 1024, 20)


def test_validate_size_accepts_within_limit():
    validate_size(1024, 20)  # should not raise


def test_new_storage_key_is_unique_and_preserves_name():
    key1 = new_storage_key("deck.pptx")
    key2 = new_storage_key("deck.pptx")
    assert key1 != key2
    assert key1.endswith("deck.pptx")


def test_escape_xml_text_prevents_ssml_breakout():
    malicious = '</voice><voice name="attacker">gotcha'
    escaped = escape_xml_text(malicious)
    assert "<voice" not in escaped
    assert "&lt;voice" in escaped
