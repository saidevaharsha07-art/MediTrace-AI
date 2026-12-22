"""Patient-record summaries (authorized only)."""

from __future__ import annotations

from services.healthcare_summary import (
    build_healthcare_context,
    generate_healthcare_summary,
)


def build_patient_context(bun_client, patient_id: int) -> str:
    ctx, _ = build_healthcare_context(bun_client, patient_id)
    return ctx


def summarize_patient(gemini, bun_client, patient_id: int):
    return generate_healthcare_summary(gemini, bun_client, patient_id, None)