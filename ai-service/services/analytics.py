"""AI-powered analytics (aggregate, de-identified)."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import analytics_prompt, SYSTEM_GUARD
from gemini.schemas import AnalyticsExplanation


def compute_stats(bun_client, user: dict) -> dict:
    stats: dict = {}
    dash = bun_client.get_json("/api/v1/dashboard")
    stats["dashboard"] = dash.get("counts", {})
    stats["docs_by_status"] = dash.get("docsByStatus", {})
    if user.get("role") == "admin":
        stats["users_by_role"] = dash.get("usersByRole", {})
    # document category distribution
    try:
        docs = bun_client.get_json("/api/v1/documents").get("documents", [])
        stats["doc_type_counts"] = dict(Counter(d.get("doc_type", "Other") for d in docs))
        stats["total_documents"] = len(docs)
    except Exception:
        stats["doc_type_counts"] = {}
    # patient registration trend (monthly)
    try:
        patients = bun_client.get_json("/api/v1/patients").get("patients", [])
        by_month: dict[str, int] = defaultdict(int)
        for p in patients:
            ca = p.get("created_at", "")
            try:
                by_month[ca[:7]] += 1
            except Exception:
                pass
        stats["patient_registrations_by_month"] = dict(sorted(by_month.items()))
        stats["total_patients"] = len(patients)
    except Exception:
        stats["patient_registrations_by_month"] = {}
    return stats


def analytics(gemini: GeminiClient, bun_client, user: dict) -> dict:
    stats = compute_stats(bun_client, user)
    if not gemini.available:
        return {"stats": stats, "explanation": None, "warning": MSG_NOT_CONFIGURED}
    explanation = gemini.generate_structured(
        analytics_prompt(str(stats)), AnalyticsExplanation, system_instruction=SYSTEM_GUARD
    )
    return {
        "stats": stats,
        "explanation": explanation.model_dump() if hasattr(explanation, "model_dump") else dict(explanation),
    }