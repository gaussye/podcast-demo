import io

from pptx import Presentation
from reportlab.pdfgen import canvas

from app.extraction import extract_text
from app.security import ValidationError


def _make_pdf_bytes(lines: list[str]) -> bytes:
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer)
    y = 800
    for line in lines:
        c.drawString(50, y, line)
        y -= 20
    c.showPage()
    c.save()
    return buffer.getvalue()


def _make_pptx_bytes(slide_texts: list[str]) -> bytes:
    prs = Presentation()
    layout = prs.slide_layouts[1]
    for text in slide_texts:
        slide = prs.slides.add_slide(layout)
        slide.shapes.title.text = text
    buffer = io.BytesIO()
    prs.save(buffer)
    return buffer.getvalue()


def test_extract_pdf_text_returns_pages():
    pdf_bytes = _make_pdf_bytes(["Hello Podcast Studio", "Second line"])
    result = extract_text("deck.pdf", ".pdf", pdf_bytes)
    assert result.filename == "deck.pdf"
    assert len(result.pages) == 1
    assert "Hello Podcast Studio" in result.pages[0].text
    assert result.total_chars > 0


def test_extract_pptx_text_returns_one_page_per_slide():
    pptx_bytes = _make_pptx_bytes(["Slide One Title", "Slide Two Title"])
    result = extract_text("deck.pptx", ".pptx", pptx_bytes)
    assert len(result.pages) == 2
    assert "Slide One Title" in result.pages[0].text
    assert "Slide Two Title" in result.pages[1].text


def test_extract_rejects_corrupt_pdf():
    try:
        extract_text("broken.pdf", ".pdf", b"not a real pdf")
        assert False, "expected ValidationError"
    except ValidationError:
        pass


def test_extract_rejects_corrupt_pptx():
    try:
        extract_text("broken.pptx", ".pptx", b"not a real pptx")
        assert False, "expected ValidationError"
    except ValidationError:
        pass


def test_extract_strips_control_characters():
    pdf_bytes = _make_pdf_bytes(["Normal text"])
    result = extract_text("deck.pdf", ".pdf", pdf_bytes)
    for page in result.pages:
        assert "\x00" not in page.text
        assert "\x1b" not in page.text
