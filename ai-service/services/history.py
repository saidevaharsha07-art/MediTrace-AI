"""AI activity history (metadata only, no raw medical content)."""

from __future__ import annotations

import hashlib
import logging

logger = logging.getLogger("meditrace.ai.history")


def make_activity_key(feature: str, user_id, *parts) -> str:
    """Build a stable, opaque idempotency key for one AI user action."""
    raw = "|".join([feature, str(user_id), *[str(p) for p in parts]])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:48]


def log_activity(client, feature: str, status: str, model: str | None = None,
                 tokens: dict | None = None, details: str = "",
                 activity_key: str | None = None) -> None:
    try:
        payload = {
            "feature": feature,
            "status": status,
            "model": model,
            "prompt_tokens": (tokens or {}).get("prompt_tokens"),
            "output_tokens": (tokens or {}).get("output_tokens"),
            "total_tokens": (tokens or {}).get("total_tokens"),
            "details": details[:200],
        }
        if activity_key:
            payload["activity_key"] = activity_key[:120]
        client.post_json("/api/v1/ai/activity", payload)
    except Exception as exc:  # noqa: BLE001
        # History must never break the main flow.
        logger.warning("ai_activity_log_failed: %s", type(exc).__name__)
