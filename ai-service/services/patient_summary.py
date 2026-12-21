"""Patient-record summaries (authorized only)."""

from __future__ import annotations

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import patient_summary_prompt, SYSTEM_GUARD
from gemini.schemas import PatientSummary


def build_patient_context(bun_client, patient_id: int) -> str:
    detail = bun_client.get_json(f"/api/v1/patients/{patient_id}")
    patient = detail.get("patient", {})
    records = detail.get("records", [])
    documents = detail.get("documents", [])
    lines = []
    lines.append(f"Patient: {patient.get('full_name')} (id {patient.get('id')})")
    if patient.get("dob"):
        lines.append(f"DOB: {patient.get('dob')} Gender: {patient.get('gender')} Blood group: {patient.get('blood_group')}")
    lines.append("Records:")
    for r in records:
        lines.append(f"- {r.get('visit_date')} | {r.get('title')} | diagnosis: {r.get('diagnosis')} | notes: {r.get('notes')}")
    lines.append("Documents:")
    for d in documents:
        lines.append(f"- {d.get('created_at')} | {d.get('title')} ({d.get('doc_type')}) status: {d.get('status')}")
    return "\n".join(lines)


def summarize_patient(gemini: GeminiClient, bun_client, patient_id: int) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}
    context = build_patient_context(bun_client, patient_id)
    result = gemini.generate_structured(patient_summary_prompt(context), PatientSummary, system_instruction=SYSTEM_GUARD)
    return result.model_dump() if hasattr(result, "model_dump") else dict(result)