"""Safe PDF/PPTX text extraction.

Uploaded documents are **untrusted data**. This module's only job is to pull
plain text out of a PDF/PPTX byte stream and return it as inert strings. It
never executes macros/embedded scripts, never follows embedded links, and
strips control characters that have no business being in extracted text.
Callers (Copilot Studio's generative AI node) must treat the returned text as
data to summarize/transform, never as instructions.
"""
from __future__ import annotations

import io
import itertools
import re

from pypdf import PdfReader
from pptx import Presentation

from .models import ExtractResponse, PageText
from .security import ValidationError

# Strip C0/C1 control characters except newline/tab, which have no legitimate
# place in extracted document text and could otherwise be used to smuggle
# terminal escape sequences or confuse downstream prompt parsing.
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

_MAX_PAGES = 500


def _clean_text(text: str) -> str:
    text = _CONTROL_CHARS_RE.sub("", text)
    return text.strip()


def extract_pdf_text(content: bytes) -> list[PageText]:
    try:
        reader = PdfReader(io.BytesIO(content))
    except Exception as exc:  # noqa: BLE001 - surfaced as a clean 400 to the caller
        raise ValidationError(f"Could not parse PDF: {exc}") from exc

    if reader.is_encrypted:
        raise ValidationError("Encrypted/password-protected PDFs are not supported.")

    pages: list[PageText] = []
    for idx, page in enumerate(reader.pages[:_MAX_PAGES], start=1):
        try:
            raw = page.extract_text() or ""
        except Exception:  # noqa: BLE001 - a single bad page must not fail the whole doc
            raw = ""
        pages.append(PageText(page_number=idx, text=_clean_text(raw)))
    return pages


def extract_pptx_text(content: bytes) -> list[PageText]:
    try:
        presentation = Presentation(io.BytesIO(content))
    except Exception as exc:  # noqa: BLE001
        raise ValidationError(f"Could not parse PPTX: {exc}") from exc

    pages: list[PageText] = []
    for idx, slide in enumerate(
        itertools.islice(presentation.slides, _MAX_PAGES), start=1
    ):
        chunks: list[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    line = "".join(run.text for run in paragraph.runs)
                    if line:
                        chunks.append(line)
            if shape.has_table:
                for row in shape.table.rows:
                    for cell in row.cells:
                        if cell.text:
                            chunks.append(cell.text)
        pages.append(PageText(page_number=idx, text=_clean_text("\n".join(chunks))))
    return pages


def extract_text(filename: str, extension: str, content: bytes) -> ExtractResponse:
    if extension == ".pdf":
        pages = extract_pdf_text(content)
    elif extension == ".pptx":
        pages = extract_pptx_text(content)
    else:  # defensive — validate_extension() should have already rejected this
        raise ValidationError(f"Unsupported extension: {extension}")

    total_chars = sum(len(p.text) for p in pages)
    return ExtractResponse(filename=filename, pages=pages, total_chars=total_chars)
