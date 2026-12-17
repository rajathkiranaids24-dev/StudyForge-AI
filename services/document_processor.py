"""Document text extraction, cleaning, section detection, and chunking."""

from __future__ import annotations

import io
import re
from pathlib import Path
from typing import Any

from utils.config import generate_with_model_fallback, is_gemini_configured

ALLOWED_EXTENSIONS = {"pdf", "docx", "pptx", "txt"}


def clean_extracted_text(raw: str) -> str:
    text = raw.replace("\x00", "")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"([A-Za-z])-\n([a-z])", r"\1\2", text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def detect_section_title(text: str, fallback: str) -> str:
    lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
    heading_re = re.compile(
        r"^(#{1,4}\s+|(Chapter|Section|Unit|Module|Lecture|Part|Slide)\s+\d+|(\d+\.)+\s+[A-Z])",
        re.IGNORECASE,
    )
    for line in lines[:6]:
        if heading_re.match(line) and len(line) <= 110:
            return re.sub(r"^#{1,4}\s+", "", line).strip()
        if (
            6 <= len(line) <= 85
            and not re.search(r"[.!?]$", line)
            and re.match(r"^[A-Z0-9]", line)
            and len(line.split()) <= 12
        ):
            return line
    return fallback


def _attempt_pdf_ocr_with_gemini(pdf_bytes: bytes) -> list[dict[str, Any]]:
    if not is_gemini_configured():
        raise RuntimeError(
            "No selectable text found in this PDF (appears to be a scanned/image-only PDF). "
            "Configure GEMINI_API_KEY in Secrets or .env to enable Vision OCR, or upload a text-based PDF."
        )
    from google.genai import types

    part = types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf")
    prompt = (
        "Perform verbatim OCR on every page of this PDF. Preserve headings, formulas, tables, and lists. "
        "Prefix each page strictly with [Page N] where N is the 1-based page number. Do not summarize."
    )
    response = generate_with_model_fallback(contents=[part, prompt])
    ocr_raw = response.text or ""
    matches = list(re.finditer(r"\[Page\s+(\d+)\]", ocr_raw, flags=re.IGNORECASE))
    pages: list[dict[str, Any]] = []
    if matches:
        last_sec = "Page 1"
        for i, m in enumerate(matches):
            pnum = int(m.group(1) or (i + 1))
            start = m.end()
            end = matches[i + 1].start() if i + 1 < len(matches) else len(ocr_raw)
            cleaned = clean_extracted_text(ocr_raw[start:end])
            if cleaned:
                last_sec = detect_section_title(cleaned, f"Page {pnum}")
                pages.append({"page_number": pnum, "section_title": last_sec, "text": cleaned})
    else:
        cleaned = clean_extracted_text(ocr_raw)
        if cleaned:
            pages.append(
                {"page_number": 1, "section_title": detect_section_title(cleaned, "Page 1"), "text": cleaned}
            )
    return pages


def extract_document_pages(
    file_bytes: bytes,
    file_type: str,
) -> tuple[list[dict[str, Any]], str]:
    """Extract cleaned pages with page numbers & section titles from PDF, DOCX, PPTX, or TXT."""
    if not file_bytes:
        raise ValueError("The uploaded file is empty (0 bytes).")

    ftype = file_type.lower().lstrip(".")
    if ftype not in ALLOWED_EXTENSIONS:
        raise ValueError(f"Unsupported file format '.{ftype}'. Allowed: PDF, DOCX, PPTX, TXT.")

    if ftype == "txt":
        raw = file_bytes.decode("utf-8", errors="replace")
        matches = list(re.finditer(r"\[Page\s+(\d+)\]", raw, flags=re.IGNORECASE))
        if matches:
            pages: list[dict[str, Any]] = []
            last_sec = "Introduction"
            for i, m in enumerate(matches):
                pnum = int(m.group(1) or (i + 1))
                start = m.end()
                end = matches[i + 1].start() if i + 1 < len(matches) else len(raw)
                cleaned = clean_extracted_text(raw[start:end])
                if cleaned:
                    last_sec = detect_section_title(cleaned, last_sec)
                    pages.append({"page_number": pnum, "section_title": last_sec, "text": cleaned})
            if pages:
                return pages, "text"

        cleaned_all = clean_extracted_text(raw)
        if not cleaned_all:
            raise ValueError("The uploaded TXT file contains no readable text.")
        pages = []
        step = 2400
        for i in range(0, len(cleaned_all), step):
            chunk = cleaned_all[i : i + step].strip()
            if chunk:
                pnum = len(pages) + 1
                pages.append(
                    {
                        "page_number": pnum,
                        "section_title": detect_section_title(chunk, f"Page {pnum}"),
                        "text": chunk,
                    }
                )
        return pages or [{"page_number": 1, "section_title": "Document Overview", "text": cleaned_all}], "text"

    if ftype == "pdf":
        pages = []
        try:
            import pymupdf as fitz

            with fitz.open(stream=file_bytes, filetype="pdf") as doc:
                for idx, page in enumerate(doc, start=1):
                    cleaned = clean_extracted_text(page.get_text("text") or "")
                    if cleaned:
                        pages.append(
                            {
                                "page_number": idx,
                                "section_title": detect_section_title(cleaned, f"Page {idx}"),
                                "text": cleaned,
                            }
                        )
        except Exception:
            # Fallback to pypdf
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(file_bytes))
            for idx, page in enumerate(reader.pages, start=1):
                cleaned = clean_extracted_text(page.extract_text() or "")
                if cleaned:
                    pages.append(
                        {
                            "page_number": idx,
                            "section_title": detect_section_title(cleaned, f"Page {idx}"),
                            "text": cleaned,
                        }
                    )

        word_total = len(" ".join(p["text"] for p in pages).split())
        if not pages or word_total < 10:
            ocr_pages = _attempt_pdf_ocr_with_gemini(file_bytes)
            ocr_words = len(" ".join(p["text"] for p in ocr_pages).split())
            if not ocr_pages or ocr_words < 10:
                raise ValueError(
                    "OCR could not extract sufficient readable text from this scanned PDF."
                )
            return sorted(ocr_pages, key=lambda x: x["page_number"]), "ocr"

        return sorted(pages, key=lambda x: x["page_number"]), "text"

    if ftype == "docx":
        import docx

        doc = docx.Document(io.BytesIO(file_bytes))
        paragraphs = [p.text.strip() for p in doc.paragraphs if p.text and p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                row_txt = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
                if row_txt:
                    paragraphs.append(row_txt)

        raw = clean_extracted_text("\n\n".join(paragraphs))
        if not raw:
            raise ValueError("The uploaded DOCX file contains no extractable text.")

        pages = []
        current = ""
        pnum = 1
        for para in [p for p in raw.split("\n\n") if p.strip()]:
            if current and len(current) + len(para) + 2 > 2400:
                trimmed = current.strip()
                pages.append(
                    {
                        "page_number": pnum,
                        "section_title": detect_section_title(trimmed, f"Section {pnum}"),
                        "text": trimmed,
                    }
                )
                pnum += 1
                current = para
            else:
                current = f"{current}\n\n{para}" if current else para
        if current.strip():
            trimmed = current.strip()
            pages.append(
                {
                    "page_number": pnum,
                    "section_title": detect_section_title(trimmed, f"Section {pnum}"),
                    "text": trimmed,
                }
            )
        return pages, "text"

    if ftype == "pptx":
        from pptx import Presentation

        prs = Presentation(io.BytesIO(file_bytes))
        if len(prs.slides) == 0:
            raise ValueError("No slides found inside the uploaded PPTX file.")

        pages = []
        for idx, slide in enumerate(prs.slides, start=1):
            parts: list[str] = []
            for shape in slide.shapes:
                if getattr(shape, "has_text_frame", False) and shape.text_frame:
                    for para in shape.text_frame.paragraphs:
                        txt = "".join(run.text for run in para.runs).strip() or para.text.strip()
                        if txt:
                            parts.append(txt)
                elif getattr(shape, "has_table", False) and shape.table:
                    for row in shape.table.rows:
                        row_txt = " | ".join(c.text.strip() for c in row.cells if c.text.strip())
                        if row_txt:
                            parts.append(row_txt)
            slide_text = clean_extracted_text("\n".join(parts))
            if slide_text:
                pages.append(
                    {
                        "page_number": idx,
                        "section_title": detect_section_title(slide_text, f"Slide {idx}"),
                        "text": slide_text,
                    }
                )

        if not pages:
            raise ValueError("No text content found in the PPTX slides.")
        return pages, "text"

    raise ValueError(f"Unsupported file type: {file_type}")


def chunk_pages(
    pages: list[dict[str, Any]],
    target_chars: int = 950,
    overlap_chars: int = 150,
) -> list[dict[str, Any]]:
    """Split extracted pages into overlapping chunks while preserving page numbers & section titles."""
    chunks: list[dict[str, Any]] = []
    idx = 0

    for page in pages:
        cleaned = clean_extracted_text(page["text"])
        if not cleaned:
            continue

        if len(cleaned) <= target_chars:
            chunks.append(
                {
                    "page_number": page["page_number"],
                    "section_title": page["section_title"],
                    "chunk_index": idx,
                    "content": cleaned,
                    "token_estimate": max(1, len(cleaned) // 4),
                }
            )
            idx += 1
            continue

        sentences = re.split(r"(?<=[.!?])\s+|\n+", cleaned)
        buf = ""
        for sent in sentences:
            if not sent.strip():
                continue
            if buf and len(buf) + len(sent) + 1 > target_chars and len(buf) > 100:
                chunk_text = buf.strip()
                chunks.append(
                    {
                        "page_number": page["page_number"],
                        "section_title": detect_section_title(chunk_text, page["section_title"]),
                        "chunk_index": idx,
                        "content": chunk_text,
                        "token_estimate": max(1, len(chunk_text) // 4),
                    }
                )
                idx += 1
                overlap = chunk_text[-overlap_chars:].strip()
                buf = f"{overlap} {sent}" if overlap else sent
            else:
                buf = f"{buf} {sent}" if buf else sent

        if buf.strip():
            chunk_text = buf.strip()
            chunks.append(
                {
                    "page_number": page["page_number"],
                    "section_title": detect_section_title(chunk_text, page["section_title"]),
                    "chunk_index": idx,
                    "content": chunk_text,
                    "token_estimate": max(1, len(chunk_text) // 4),
                }
            )
            idx += 1

    return chunks
