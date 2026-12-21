"""Configuration for the MediTrace AI service."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

# Load .env from project root (parent of ai-service) then local.
# Tests set MEDITRACE_DISABLE_DOTENV=1 so a developer key is never used in unit tests.
ROOT = Path(__file__).resolve().parent.parent
if os.getenv("MEDITRACE_DISABLE_DOTENV") != "1":
    for candidate in (ROOT / ".env", Path(__file__).resolve().parent / ".env"):
        if candidate.exists():
            load_dotenv(candidate, override=False)

MAX_GEMINI_RETRIES = 3


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(maximum, value))


@dataclass(frozen=True)
class Settings:
    bun_base_url: str
    gemini_api_key: str | None
    gemini_model: str
    gemini_fallback_model: str | None
    gemini_timeout_seconds: int
    gemini_max_retries: int
    gemini_total_timeout_seconds: int
    max_upload_bytes: int
    ai_history_enabled: bool


def load_settings() -> Settings:
    bun_base = os.getenv("MEDITRACE_BASE_URL", "http://127.0.0.1:3000").rstrip("/")
    key = os.getenv("GEMINI_API_KEY")
    if key:
        key = key.strip()
    model = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    fallback = os.getenv("GEMINI_FALLBACK_MODEL", "").strip() or None
    timeout = _env_int("GEMINI_TIMEOUT_SECONDS", 60, 1, 300)
    max_retries = _env_int("GEMINI_MAX_RETRIES", 2, 0, MAX_GEMINI_RETRIES)
    total_timeout = _env_int("GEMINI_TOTAL_TIMEOUT_SECONDS", 90, 1, 600)
    max_upload = int(os.getenv("AI_MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))
    history = os.getenv("AI_HISTORY_ENABLED", "1").strip().lower() not in ("0", "false", "no")
    return Settings(
        bun_base_url=bun_base,
        gemini_api_key=key,
        gemini_model=model,
        gemini_fallback_model=fallback,
        gemini_timeout_seconds=timeout,
        gemini_max_retries=max_retries,
        gemini_total_timeout_seconds=total_timeout,
        max_upload_bytes=max_upload,
        ai_history_enabled=history,
    )


def gemini_configured(settings: Settings | None = None) -> bool:
    s = settings or load_settings()
    return bool(s.gemini_api_key)


def validate_startup(settings: Settings | None = None) -> list[str]:
    """Return a list of configuration warnings (empty when OK)."""
    s = settings or load_settings()
    warnings: list[str] = []
    if not s.gemini_api_key:
        warnings.append("GEMINI_API_KEY is not set. AI features that call Gemini will be disabled.")
    if not s.gemini_model:
        warnings.append("GEMINI_MODEL is empty; using default.")
    if s.gemini_timeout_seconds < 5:
        warnings.append("GEMINI_TIMEOUT_SECONDS is very small; requests may time out.")
    if s.gemini_total_timeout_seconds < s.gemini_timeout_seconds:
        warnings.append("GEMINI_TOTAL_TIMEOUT_SECONDS is lower than GEMINI_TIMEOUT_SECONDS; the total limit applies.")
    return warnings
