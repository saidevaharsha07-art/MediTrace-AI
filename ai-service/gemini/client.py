"""Gemini client wrapper for the MediTrace AI service.

Retries are bounded by a strict retry count and a total request deadline.
Only transient failures (HTTP 429, 5xx availability errors and network
timeouts) are retried. Invalid keys and invalid requests are never retried.
Technical details are logged without API keys, prompts or document content.
"""

from __future__ import annotations

import email.utils
import logging
import random
import time
from datetime import datetime, timezone
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import ValidationError

from config import MAX_GEMINI_RETRIES, load_settings

try:  # httpx is a dependency of google-genai
    import httpx

    _TIMEOUT_EXCEPTIONS: tuple[type[BaseException], ...] = (httpx.TimeoutException, TimeoutError)
    _NETWORK_EXCEPTIONS: tuple[type[BaseException], ...] = (httpx.TransportError,)
except Exception:  # pragma: no cover - fallback when httpx is unavailable
    _TIMEOUT_EXCEPTIONS = (TimeoutError,)
    _NETWORK_EXCEPTIONS = ()

logger = logging.getLogger("meditrace.ai.gemini")

# User-facing messages. Technical details stay in server logs.
MSG_NOT_CONFIGURED = "Gemini is not configured. Set GEMINI_API_KEY on the server."
MSG_UNAVAILABLE = "Gemini is temporarily unavailable. Please try again in a moment."
MSG_QUOTA = "Gemini API quota is exhausted or too many requests were sent. Please try again later."
MSG_INVALID_KEY = "The Gemini API key is invalid or not authorized. Check the server configuration."
MSG_TIMEOUT = "The Gemini request timed out. Please try again."
MSG_INVALID_REQUEST = "Gemini could not process this request because the input or response format is invalid."
MSG_MODEL_UNAVAILABLE = "The configured Gemini model is not available. Check GEMINI_MODEL on the server."
MSG_GENERIC = "Gemini could not complete the request. Please try again later."


class GeminiError(Exception):
    """Raised when a Gemini call fails. The message is safe to show to users."""


class GeminiClient:
    def __init__(self, api_key: str | None = None, model: str | None = None,
                 fallback_model: str | None = None, timeout: int | None = None,
                 max_retries: int | None = None, total_timeout: int | None = None):
        settings = load_settings()
        self.api_key = api_key or settings.gemini_api_key
        self.model = model or settings.gemini_model
        self.fallback_model = fallback_model if fallback_model is not None else settings.gemini_fallback_model
        self.timeout = timeout or settings.gemini_timeout_seconds
        retries = settings.gemini_max_retries if max_retries is None else max_retries
        try:
            retries = int(retries)
        except (TypeError, ValueError):
            retries = 2
        self.max_retries = max(0, min(MAX_GEMINI_RETRIES, retries))
        total = settings.gemini_total_timeout_seconds if total_timeout is None else total_timeout
        try:
            total = int(total)
        except (TypeError, ValueError):
            total = 90
        self.total_timeout = max(1, total)
        self._sleep = time.sleep
        self._clock = time.monotonic
        self._rand = random.uniform
        self._client: genai.Client | None = None
        if self.api_key:
            request_timeout = max(1, min(self.timeout, self.total_timeout))
            self._client = genai.Client(
                api_key=self.api_key,
                http_options=types.HttpOptions(
                    timeout=request_timeout * 1000,
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            )

    @property
    def available(self) -> bool:
        return self._client is not None

    # -- generation entry points -----------------------------------------
    def generate_text(self, prompt: str, *, system_instruction: str | None = None,
                      temperature: float = 0.2, max_output_tokens: int = 2048) -> str:
        config = types.GenerateContentConfig(
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            system_instruction=system_instruction,
        )
        return self._call(prompt, config)

    def generate_structured(self, prompt: str, schema: Any, *,
                            system_instruction: str | None = None,
                            temperature: float = 0.1) -> Any:
        config = types.GenerateContentConfig(
            temperature=temperature,
            response_mime_type="application/json",
            response_schema=schema,
            system_instruction=system_instruction,
        )
        return self._call(prompt, config, schema)

    def generate_text_parts(self, parts: list, *,
                            system_instruction: str | None = None,
                            temperature: float = 0.2, max_output_tokens: int = 4096) -> str:
        if not self._client:
            raise GeminiError(MSG_NOT_CONFIGURED)
        content_parts = []
        for p in parts:
            if isinstance(p, tuple):
                data, mime = p
                content_parts.append(types.Part.from_bytes(data=data, mime_type=mime))
            elif isinstance(p, bytes):
                content_parts.append(types.Part.from_bytes(data=data, mime_type="image/png"))
            else:
                content_parts.append(str(p))
        config = types.GenerateContentConfig(
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            system_instruction=system_instruction,
        )
        return self._call(content_parts, config)

    def generate_structured_parts(self, parts: list, schema: Any, *,
                                 system_instruction: str | None = None,
                                 temperature: float = 0.1) -> Any:
        """Structured generation from mixed text/image parts."""
        if not self._client:
            raise GeminiError(MSG_NOT_CONFIGURED)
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
        return self._call(content_parts, config, schema)

    # -- bounded retry engine --------------------------------------------
    def _call(self, contents: Any, config: Any, schema: Any = None) -> Any:
        if not self._client:
            raise GeminiError(MSG_NOT_CONFIGURED)

        deadline = self._clock() + self.total_timeout
        models = [self.model]
        if self.fallback_model and self.fallback_model != self.model:
            models.append(self.fallback_model)
        attempts_per_model = 1 + self.max_retries
        last_kind = "unknown"
        last_exc: Exception | None = None

        for model in models:
            for attempt in range(attempts_per_model):
                if self._clock() >= deadline:
                    raise GeminiError(MSG_TIMEOUT) from last_exc
                try:
                    resp = self._client.models.generate_content(
                        model=model, contents=contents, config=config,
                    )
                    return self._parse(resp, schema)
                except Exception as exc:  # noqa: BLE001
                    kind = self._classify(exc)
                    last_kind = kind
                    last_exc = exc
                    self._log_failure(model, attempt + 1, kind, exc)
                    if kind == "invalid_key":
                        raise GeminiError(MSG_INVALID_KEY) from exc
                    if kind == "invalid_request":
                        raise GeminiError(MSG_INVALID_REQUEST) from exc
                    if kind == "model_unavailable":
                        break  # try the configured fallback model if present
                    if kind in ("quota", "unavailable", "timeout"):
                        if attempt + 1 < attempts_per_model:
                            delay = self._delay_for(kind, attempt, exc)
                            remaining = deadline - self._clock()
                            if delay <= remaining:
                                self._sleep(delay)
                                continue
                            raise GeminiError(self._message_for(kind)) from exc
                        break  # retries exhausted for this model; try fallback
                    break  # non-retryable unknown error; try fallback
        raise GeminiError(self._message_for(last_kind)) from last_exc

    @staticmethod
    def _parse(resp: Any, schema: Any) -> Any:
        if schema is None:
            return (resp.text or "").strip()
        parsed = getattr(resp, "parsed", None)
        if parsed is not None:
            return parsed
        return schema.model_validate_json(resp.text)

    @staticmethod
    def _message_for(kind: str) -> str:
        return {
            "invalid_key": MSG_INVALID_KEY,
            "invalid_request": MSG_INVALID_REQUEST,
            "quota": MSG_QUOTA,
            "unavailable": MSG_UNAVAILABLE,
            "timeout": MSG_TIMEOUT,
            "model_unavailable": MSG_MODEL_UNAVAILABLE,
            "not_configured": MSG_NOT_CONFIGURED,
        }.get(kind, MSG_GENERIC)

    def _classify(self, exc: Exception) -> str:
        if isinstance(exc, ValidationError):
            return "invalid_request"
        if isinstance(exc, _TIMEOUT_EXCEPTIONS):
            return "timeout"
        if "timeout" in type(exc).__name__.lower():
            return "timeout"
        if _NETWORK_EXCEPTIONS and isinstance(exc, _NETWORK_EXCEPTIONS):
            return "unavailable"

        code = getattr(exc, "code", None)
        status = str(getattr(exc, "status", "") or "").upper()
        text = str(exc).lower()

        if isinstance(exc, genai_errors.APIError) or code is not None:
            if code in (401, 403) or status in ("UNAUTHENTICATED", "PERMISSION_DENIED"):
                return "invalid_key"
            if code == 429 or status == "RESOURCE_EXHAUSTED":
                return "quota"
            if code == 400 or status == "INVALID_ARGUMENT":
                if ("api_key_invalid" in text or "api key not valid" in text
                        or "api key is invalid" in text or "api key expired" in text):
                    return "invalid_key"
                return "invalid_request"
            if code == 404 or status == "NOT_FOUND":
                return "model_unavailable"
            if code in (500, 502, 503) or status == "UNAVAILABLE":
                return "unavailable"
            if code == 504 or status == "DEADLINE_EXCEEDED":
                return "timeout"
        return "unknown"

    def _delay_for(self, kind: str, retry_index: int, exc: Exception) -> float:
        if kind == "quota":
            retry_after = self._retry_after_seconds(exc)
            if retry_after is not None:
                return max(0.0, retry_after)
        base = 0.5 if kind != "timeout" else 0.25
        exp = min(8.0, base * (2 ** retry_index))
        return exp + self._rand(0.0, 0.25)

    @staticmethod
    def _retry_after_seconds(exc: Exception) -> float | None:
        response = getattr(exc, "response", None)
        headers = getattr(response, "headers", None)
        if headers is None:
            return None
        try:
            raw = headers.get("retry-after") or headers.get("Retry-After")
        except Exception:  # noqa: BLE001
            return None
        if raw is None:
            return None
        raw = str(raw).strip()
        try:
            value = float(raw)
            return value if value >= 0 else None
        except ValueError:
            pass
        try:
            dt = email.utils.parsedate_to_datetime(raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return max(0.0, (dt - datetime.now(timezone.utc)).total_seconds())
        except Exception:  # noqa: BLE001
            return None

    def _log_failure(self, model: str, attempt: int, kind: str, exc: Exception) -> None:
        text = str(exc)
        if self.api_key:
            text = text.replace(self.api_key, "[redacted]")
        text = " ".join(text.split())[:300]
        code = getattr(exc, "code", None)
        logger.warning(
            "gemini_call_failed model=%s attempt=%d kind=%s code=%s error=%s",
            model, attempt, kind, code, text,
        )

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
