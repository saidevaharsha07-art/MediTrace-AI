"""Role-aware conversational assistant."""

from __future__ import annotations

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import chat_system, SYSTEM_GUARD
from gemini.schemas import ChatResponse


def build_context(bun_client, user: dict, patient_id: int | None = None) -> str:
    role = user.get("role")
    lines = [f"User role: {role}; name: {user.get('name')}"]
    try:
        if role == "admin":
            dash = bun_client.get_json("/api/v1/dashboard")
            lines.append(f"Dashboard counts: {dash.get('counts')}")
            lines.append(f"Docs by status: {dash.get('docsByStatus')}")
        elif role == "doctor":
            if patient_id:
                detail = bun_client.get_json(f"/api/v1/patients/{patient_id}")
                p = detail.get("patient", {})
                lines.append(f"Patient: {p.get('full_name')} DOB {p.get('dob')}")
                for r in detail.get("records", [])[:10]:
                    lines.append(f"Record {r.get('visit_date')}: {r.get('title')} - {r.get('diagnosis')}")
            dash = bun_client.get_json("/api/v1/dashboard")
            lines.append(f"My patient count: {dash.get('counts', {}).get('myPatients')}")
        elif role == "reviewer":
            dash = bun_client.get_json("/api/v1/dashboard")
            lines.append(f"Pending docs: {dash.get('counts', {}).get('pending')}")
            docs = bun_client.get_json("/api/v1/documents").get("documents", [])[:10]
            for d in docs:
                if d.get("status") == "pending":
                    lines.append(f"Pending: {d.get('title')} ({d.get('doc_type')}) for {d.get('patient_name')}")
        elif role == "patient":
            dash = bun_client.get_json("/api/v1/dashboard")
            p = dash.get("patient")
            if p:
                lines.append(f"Patient: {p.get('full_name')}")
            for r in dash.get("recentRecords", [])[:5]:
                lines.append(f"Record {r.get('visit_date')}: {r.get('title')} - {r.get('diagnosis')}")
            for d in dash.get("recentDocuments", [])[:5]:
                lines.append(f"Doc {d.get('title')} status {d.get('status')}")
    except Exception as exc:  # noqa: BLE001
        lines.append(f"(context fetch failed: {exc})")
    return "\n".join(lines)


def chat(gemini: GeminiClient, bun_client, user: dict, message: str,
         patient_id: int | None = None, history: list | None = None) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}
    context = build_context(bun_client, user, patient_id)
    system = chat_system(user.get("role", "patient")) + "\n\nContext (authorized data only):\n" + context
    prompt = message
    if history:
        prior = [h for h in history if not (h.get("role") == "user" and h.get("content") == message)]
        if prior:
            prompt = "\n".join(f"{h['role']}: {h['content']}" for h in prior[-6:]) + "\nuser: " + message
    result = gemini.generate_structured(prompt, ChatResponse, system_instruction=system)
    return result.model_dump() if hasattr(result, "model_dump") else dict(result)