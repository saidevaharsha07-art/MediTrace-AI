"""Medical document intelligence."""

from __future__ import annotations

import hashlib
import logging

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import document_analysis_prompt, SYSTEM_GUARD, contains_injection
from gemini.schemas import DocumentMetadata

logger = logging.getLogger("meditrace.ai.docintel")


def document_request_key(data: bytes, mime: str, action: str) -> str:
    """Stable opaque key for one document and action, used to prevent duplicates."""
    digest = hashlib.sha256(data).hexdigest()
    return f"{action}-{digest}-{mime}"


def extract_pdf_text(data: bytes) -> str:
    try:
        import fitz  # PyMuPDF

        doc = fitz.open(stream=data, filetype="pdf")
        text = "\n".join(page.get_text() for page in doc)
        doc.close()
        return text
    except Exception as exc:  # noqa: BLE001
        logger.warning("pdf_extract_failed: %s", type(exc).__name__)
        return ""


def analyze_document(gemini: GeminiClient, data: bytes, mime: str) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}

    if mime == "application/pdf":
        text = extract_pdf_text(data)
        if not text.strip():
            return {"error": "Could not read this PDF. Upload a valid text-based PDF or an image."}
        if contains_injection(text):
            logger.warning("possible_prompt_injection_in_document")
        prompt = document_analysis_prompt(text)
        result = gemini.generate_structured(prompt, DocumentMetadata, system_instruction=SYSTEM_GUARD)
        return result.model_dump() if hasattr(result, "model_dump") else dict(result)

    # image
    if mime.startswith("image/"):
        prompt = (
            "Analyze this medical image/document. Extract any visible text, metadata, measurements, "
            "and explain terminology. Do not invent data."
        )
        result = gemini.generate_structured_parts(
            [(data, mime), prompt], DocumentMetadata, system_instruction=SYSTEM_GUARD
        )
        return result.model_dump() if hasattr(result, "model_dump") else dict(result)

    return {"error": "Unsupported document type. Upload a PDF, PNG, JPEG or WebP file."}