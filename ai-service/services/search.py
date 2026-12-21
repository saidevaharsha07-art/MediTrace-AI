"""Natural-language search over authorized records."""

from __future__ import annotations

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import SYSTEM_GUARD


def collect_authorized_items(bun_client, user: dict) -> list[dict]:
    items: list[dict] = []
    role = user.get("role")
    try:
        docs = bun_client.get_json("/api/v1/documents").get("documents", [])
        for d in docs:
            items.append({"type": "document", "id": d.get("id"), "title": d.get("title"),
                          "doc_type": d.get("doc_type"), "status": d.get("status"),
                          "patient": d.get("patient_name"), "created_at": d.get("created_at")})
    except Exception:
        pass
    if role in ("admin", "doctor", "patient"):
        try:
            patients = bun_client.get_json("/api/v1/patients").get("patients", [])
            for p in patients:
                items.append({"type": "patient", "id": p.get("id"), "name": p.get("full_name"),
                              "created_at": p.get("created_at")})
        except Exception:
            pass
    if role in ("doctor", "patient"):
        # records come per patient; fetch for first few patients only to stay minimal
        pass
    return items


def smart_search(gemini: GeminiClient, bun_client, user: dict, query: str) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}
    items = collect_authorized_items(bun_client, user)
    # Simple keyword prefilter to avoid sending whole DB.
    q = query.lower()
    filtered = []
    for it in items:
        blob = " ".join(str(v) for v in it.values()).lower()
        if any(tok in blob for tok in q.split() if len(tok) > 2) or not q.strip():
            filtered.append(it)
    filtered = filtered[:40]
    prompt = (
        f"User query: {query}\n\n"
        f"Authorized items (JSON): {filtered}\n\n"
        "Respond with a concise answer summarizing matching items. If none, say so. "
        "Do not invent data. Include a disclaimer that this is not medical advice."
    )
    answer = gemini.generate_text(prompt, system_instruction=SYSTEM_GUARD)
    return {"query": query, "matches": filtered, "answer": answer}