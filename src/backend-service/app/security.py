"""Input validation and sanitization helpers.

Uploaded files and any text derived from them are treated as **untrusted
data** throughout this service: we validate type/size defensively, strip
dangerous filename components, and never interpret extracted text as
instructions or code.
"""
from __future__ import annotations

import os
import re
import secrets
import unicodedata

from fastapi import HTTPException, status

_SAFE_CHARS_RE = re.compile(r"[^A-Za-z0-9._-]+")


class ValidationError(HTTPException):
    def __init__(self, detail: str):
        super().__init__(status_code=status.HTTP_400_BAD_REQUEST, detail=detail)


def sanitize_filename(raw_filename: str) -> str:
    """Return a safe, storage-key-friendly filename.

    - Strips any directory components (path traversal defense).
    - Normalizes unicode and drops anything outside a small safe charset.
    - Falls back to a generic name if nothing safe remains.
    """
    if not raw_filename:
        return "upload"
    # Strip path components from both POSIX and Windows-style separators.
    base = raw_filename.replace("\\", "/").split("/")[-1]
    base = unicodedata.normalize("NFKC", base)
    base = _SAFE_CHARS_RE.sub("_", base).strip("._")
    return base or "upload"


def validate_extension(filename: str, allowed_extensions: tuple[str, ...]) -> str:
    _, ext = os.path.splitext(filename.lower())
    if ext not in allowed_extensions:
        raise ValidationError(
            f"Unsupported file type '{ext or 'unknown'}'. Allowed: {', '.join(allowed_extensions)}"
        )
    return ext


def validate_size(content_length: int, max_mb: int) -> None:
    max_bytes = max_mb * 1024 * 1024
    if content_length <= 0:
        raise ValidationError("Uploaded file is empty.")
    if content_length > max_bytes:
        raise ValidationError(f"File exceeds the {max_mb} MB size limit.")


def new_storage_key(sanitized_filename: str) -> str:
    """Random-suffixed storage key so the raw user filename is never trusted
    as-is for path construction, and re-uploads never collide/overwrite."""
    suffix = secrets.token_hex(8)
    return f"{suffix}-{sanitized_filename}"


def escape_xml_text(text: str) -> str:
    """Escape text for safe inclusion inside SSML/XML content.

    This is the critical defense that prevents a malicious turn (derived from
    an untrusted uploaded document, then possibly rephrased by an LLM) from
    breaking out of a <voice>/<speak> element and injecting extra SSML
    elements/attributes into the Speech synthesis request.
    """
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )
