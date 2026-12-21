"""Gemini client wrapper for the MediTrace AI service."""

from __future__ import annotations

import logging
from typing import Any

from google import genai
from google.genai import types

from config import load_settings

logger = logging.getLogger("meditrace.ai.gemini")


class GeminiError(Exception):
    """Raised when a Gemini call fails."""


class GeminiClient:
    def __init__(self, api_key: str | None = None, model: str | None = None,
                 fallback_model: str | None = None, timeout: int | None = None):
        settings = load_settings()
        self.api_key = api_key or settings.gemini_api_key
        self.model = model or settings.gemini_model
        self.fallback_model = fallback_model if fallback_model is not None else settings.gemini_fallback_model
        self.timeout = timeout or settings.gemini_timeout_seconds
        self._client: genai.Client | None = None
        if self.api_key:
            self._client = genai.Client(
                api_key=self.api_key,
                http_options=types.HttpOptions(
                    timeout=self.timeout * 1000,
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            )

    @property
    def available(self) -> bool:
        return self._client is not None

    def generate_text(self, prompt: str, *, system_instruction: str | None = None,
                      temperature: float = 0.2, max_output_tokens: int = 2048) -> str:
        if not self._client:
            raise GeminiError("GEMINI_API_KEY is not configured.")
        config = types.GenerateContentConfig(
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            system_instruction=system_instruction,
        )
        try:
            resp = self._client.models.generate_content(
                model=self.model, contents=prompt, config=config,
            )
            return (resp.text or "").strip()
        except Exception as exc:  # noqa: BLE001
            logger.warning("gemini_primary_failed: %s", exc)
            if self.fallback_model and self.fallback_model != self.model:
                try:
                    resp = self._client.models.generate_content(
                        model=self.fallback_model, contents=prompt, config=config,
                    )
                    return (resp.text or "").strip()
                except Exception as exc2:  # noqa: BLE001
                    raise GeminiError(f"Gemini request failed: {exc2}") from exc2
            raise GeminiError(f"Gemini request failed: {exc}") from exc

    def generate_structured(self, prompt: str, schema: Any, *,
                            system_instruction: str | None = None,
                            temperature: float = 0.1) -> Any:
        if not self._client:
            raise GeminiError("GEMINI_API_KEY is not configured.")
        config = types.GenerateContentConfig(
            temperature=temperature,
            response_mime_type="application/json",
            response_schema=schema,
            system_instruction=system_instruction,
        )
        last_exc: Exception | None = None
        for model in ([self.model] + ([self.fallback_model] if self.fallback_model and self.fallback_model != self.model else [])):
            try:
                resp = self._client.models.generate_content(model=model, contents=prompt, config=config)
                parsed = getattr(resp, "parsed", None)
                if parsed is not None:
                    return parsed
                import json

                return schema.model_validate_json(resp.text)
            except Exception as exc:  # noqa: BLE001
                last_exc = exc
                logger.warning("gemini_structured_failed model=%s: %s", model, exc)
        raise GeminiError(f"Gemini structured request failed: {last_exc}")

    def generate_structured_parts(self, parts: list, schema: Any, *,
                                 system_instruction: str | None = None,
                                 temperature: float = 0.1) -> Any:
        """Structured generation from mixed text/image parts."""
        if not self._client:
            raise GeminiError("GEMINI_API_KEY is not configured.")
        content_parts = []
        for p in parts:
            if isinstance(p, tuple):
                data, mime = p
                content_parts.append(types.Part.from_bytes(data=data, mime_type=mime))
            elif isinstance(p, bytes):
                content_parts.append(types.Part.from_bytes(data=p, mime_type="image/png"))
            else:
                content_parts.append(str(p))
        config = types.GenerateContentConfig(
            temperature=temperature,
            response_mime_type="application/json",
            response_schema=schema,
            system_instruction=system_instruction,
        )
        last_exc = None
        for model in ([self.model] + ([self.fallback_model] if self.fallback_model and self.fallback_model != self.model else [])):
            try:
                resp = self._client.models.generate_content(model=model, contents=content_parts, config=config)
                parsed = getattr(resp, "parsed", None)
                if parsed is not None:
                    return parsed
                import json

                return schema.model_validate_json(resp.text)
            except Exception as exc:  # noqa: BLE001
                last_exc = exc
                logger.warning("gemini_parts_failed model=%s: %s", model, exc)
        raise GeminiError(f"Gemini structured request failed: {last_exc}")

    @staticmethod
    def extract_usage(response: Any) -> dict:
        try:
            um = response.usage_metadata
            return {
                "prompt_tokens": getattr(um, "prompt_token_count", None),
                "output_tokens": getattr(um, "candidates_token_count", None),
                "total_tokens": getattr(um, "total_token_count", None),
            }
        except Exception:
            return {}