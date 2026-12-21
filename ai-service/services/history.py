"""AI activity history (metadata only, no raw medical content)."""

from __future__ import annotations

import logging
from datetime import datetime, timezone

logger = logging.getLogger("meditrace.ai.history")


def log_activity(client, feature: str, status: str, model: str | None = None,
                 tokens: dict | None = None, details: str = "") -> None:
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
        client.post_json("/api/v1/ai/activity", payload)
    except Exception as exc:  # noqa: BLE001
        # History must never break the main flow.
        logger.warning("ai_activity_log_failed: %s", exc)