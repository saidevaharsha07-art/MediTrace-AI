"""Longitudinal patient healthcare summary (authorized only).

Builds a complete medical history from all accessible records/documents and
uses Gemini to produce a structured, source-traceable summary. Never sends
HIGH-sensitivity or unauthorized content; access is enforced by the Bun
backend via the user's session.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import healthcare_summary_prompt, SYSTEM_GUARD
from gemini.schemas import HealthcareSummary

logger = logging.getLogger("meditrace.ai.healthcare_summary")


def _extract_pdf_text(data: bytes) -> str:
    try:
        import fitz  # PyMuPDF

        doc = fitz.open(stream=data, filetype="pdf")
        text = "\n".join(page.get_text() for page in doc)
        doc.close()
        return text
    except Exception as exc:  # noqa: BLE001
        logger.warning("pdf_extract_failed: %s", type(exc).__name__)
        return ""


def _accessible_documents(bun_client, patient_id: int) -> list[dict]:
    try:
        docs = bun_client.get_json("/api/v1/documents").get("documents", [])
    except Exception:
        return []
    out = []
    for d in docs:
        if (d.get("patient_id") == patient_id or d.get("patient") == patient_id) and str(d.get("sensitivity") or "").lower() != "high":
            out.append(d)
    return [d for d in out if d.get("patient_id") == patient_id and str(d.get("sensitivity") or "").lower() != "high"]


def build_healthcare_context(bun_client, patient_id: int) -> tuple[str, list[dict]]:
    """Return (context_text, source_documents)."""
    detail = {}
    try:
        detail = bun_client.get_json(f"/api/v1/patients/{patient_id}")
    except Exception:
        detail = {}
    patient = detail.get("patient", {}) or {}
    records = detail.get("records", []) or []
    # documents endpoint (authorized, sensitivity-filtered by backend)
    all_docs = []
    try:
        all_docs = bun_client.get_json("/api/v1/documents").get("documents", [])
    except Exception:
        all_docs = []
    docs = [
        d for d in all_docs
        if d.get("patient_id") == patient_id
        and str(d.get("sensitivity") or "").lower() != "high"
    ]

    lines: list[str] = []
    lines.append(f"Patient: {patient.get('full_name')} (record id {patient.get('id')})")
    if patient.get("dob"):
        lines.append(f"DOB: {patient.get('dob')} Gender: {patient.get('gender')} Blood group: {patient.get('blood_group')}")
    lines.append(f"Total recorded visits/records: {len(records)}")
    if records:
        dates = sorted(r.get("visit_date") for r in records if r.get("visit_date"))
        if dates:
            lines.append(f"First visit: {dates[0]} Latest visit: {dates[-1]}")

    lines.append("\nMedical records (chronological):")
    for r in sorted(records, key=lambda x: x.get("visit_date") or ""):
        lines.append(
            f"- Visit {r.get('visit_date')} | Title: {r.get('title')} | Diagnosis: {r.get('diagnosis')} | Notes: {r.get('notes')}"
        )

    lines.append("\nDocuments (authorized):")
    source_docs: list[dict] = []
    for d in docs:
        source_docs.append(d)
        lines.append(
            f"- Document ID {d.get('id')} | Name: {d.get('title')} ({d.get('doc_type')}) | Status: {d.get('status')} | Created: {d.get('created_at')} | File: {d.get('file_name')}"
        )
        # attempt to extract text
        try:
            data, mime = bun_client.download(f"/api/v1/documents/{d.get('id')}/download")
        except Exception:
            data, mime = b"", ""
        text = ""
        if mime == "application/pdf" or (d.get("mime") == "application/pdf"):
            text = _extract_pdf_text(data)
        elif mime and mime.startswith("image/"):
            text = ""
        if text.strip():
            lines.append(f"  Document text (truncated): {text[:4000]}")

    return "\n".join(lines), source_docs


def generate_healthcare_summary(gemini: GeminiClient, bun_client, patient_id: int, user: dict | None = None) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}
    context, source_docs = build_healthcare_context(bun_client, patient_id)
    try:
        result = gemini.generate_structured(
            healthcare_summary_prompt(context), HealthcareSummary, system_instruction=SYSTEM_GUARD
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("healthcare_summary_failed: %s", type(exc).__name__)
        return {"error": str(exc)}
    data = result.model_dump() if hasattr(result, "model_dump") else dict(result)
    # enrich metadata
    data["generated_at"] = datetime.now(timezone.utc).isoformat()
    data["source_document_ids"] = [d.get("id") for d in source_docs if d.get("id") is not None]
    # ensure source refs have verification status if missing
    try:
        for src in data.get("sources", []):
            if not src.get("verification_status"):
                # match by document_id
                for d in source_docs:
                    if d.get("id") == src.get("document_id"):
                        src["verification_status"] = d.get("status")
    except Exception:
        pass
    return data


def build_patient_context(bun_client, patient_id: int) -> str:
    ctx, _ = build_healthcare_context(bun_client, patient_id)
    return ctx


# Backwards-compatible alias for existing callers/tests.
def summarize_patient(gemini: GeminiClient, bun_client, patient_id: int) -> dict:
    return generate_healthcare_summary(gemini, bun_client, patient_id, None)