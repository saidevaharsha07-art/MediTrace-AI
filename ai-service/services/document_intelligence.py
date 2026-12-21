"""Medical document intelligence."""

from __future__ import annotations

import io
import logging

from gemini.client import GeminiClient
from gemini.prompts import document_analysis_prompt, SYSTEM_GUARD, contains_injection
from gemini.schemas import DocumentMetadata

logger = logging.getLogger("meditrace.ai.docintel")


def extract_pdf_text(data: bytes) -> str:
    try:
        import fitz  # PyMuPDF

        doc = fitz.open(stream=data, filetype="pdf")
        text = "\n".join(page.get_text() for page in doc)
        doc.close()
        return text
    except Exception as exc:  # noqa: BLE001
        logger.warning("pdf_extract_failed: %s", exc)
        return ""


def analyze_document(gemini: GeminiClient, data: bytes, mime: str) -> dict:
    if not gemini.available:
        return {"error": "Gemini is not configured."}

    if mime == "application/pdf":
        text = extract_pdf_text(data)
        if not text.strip():
            return {"error": "Could not extract text from PDF."}
        if contains_injection(text):
            logger.warning("possible_prompt_injection_in_document")
        prompt = document_analysis_prompt(text)
        result = gemini.generate_structured(prompt, DocumentMetadata, system_instruction=SYSTEM_GUARD)
        return result.model_dump() if hasattr(result, "model_dump") else dict(result)

    # image
    if mime.startswith("image/"):
        if contains_injection(""):
            pass
        prompt = (
            "Analyze this medical image/document. Extract any visible text, metadata, measurements, "
            "and explain terminology. Do not invent data."
        )
        result = gemini.generate_structured_parts(
            [(data, mime), prompt], DocumentMetadata, system_instruction=SYSTEM_GUARD
        )
        return result.model_dump() if hasattr(result, "model_dump") else dict(result)

    return {"error": f"Unsupported mime type: {mime}"}