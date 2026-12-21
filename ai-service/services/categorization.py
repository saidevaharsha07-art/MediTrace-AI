"""Intelligent document categorization."""

from __future__ import annotations

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import categorization_prompt, SYSTEM_GUARD
from gemini.schemas import DocumentCategory


def categorize_document(gemini: GeminiClient, text: str) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}
    result = gemini.generate_structured(categorization_prompt(text), DocumentCategory, system_instruction=SYSTEM_GUARD)
    return result.model_dump() if hasattr(result, "model_dump") else dict(result)