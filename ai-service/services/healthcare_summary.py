"""Longitudinal patient healthcare summary (authorized only)."""

from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timezone

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import healthcare_summary_prompt, SYSTEM_GUARD
from gemini.schemas import HealthcareSummary

logger = logging.getLogger("meditrace.ai.healthcare_summary")

_EXTRACTION_CACHE: dict[str, dict] = {}


def _extract_pdf_pages(data: bytes) -> list[str]:
    try:
        import fitz  # PyMuPDF

        doc = fitz.open(stream=data, filetype="pdf")
        pages = [page.get_text() or "" for page in doc]
        doc.close()
        return pages
    except Exception as exc:  # noqa: BLE001
        logger.warning("pdf_extract_failed: %s", type(exc).__name__)
        return []


def extract_document_content(gemini: GeminiClient, data: bytes, mime: str) -> dict:
    """Return {ok, method, text, pages}. Never claims success on failure."""
    digest = hashlib.sha256(data).hexdigest() + ":" + mime
    if digest in _EXTRACTION_CACHE:
        return dict(_EXTRACTION_CACHE[digest])

    result = {"ok": False, "method": "none", "text": "", "pages": []}
    try:
        if mime == "application/pdf":
            pages = _extract_pdf_pages(data)
            if any(p.strip() for p in pages):
                result = {"ok": True, "method": "text_pdf", "text": "\n".join(pages), "pages": pages}
            elif gemini is not None and gemini.available:
                prompt = (
                    "Extract all readable text from this scanned PDF. "
                    "Preserve page boundaries using lines like [Page 1]. "
                    "If a page is unreadable, say [Page N unreadable]. Return plain text only."
                )
                text = gemini.generate_text_parts([(data, mime), prompt], system_instruction=SYSTEM_GUARD)
                pages = [text]
                if "[Page " in text:
                    import re

                    parts = re.split(r"(?=\[Page \d+\])", text)
                    pages = [p for p in parts if p.strip()] or [text]
                result = {"ok": bool(text.strip()), "method": "gemini_pdf", "text": text, "pages": pages}
            else:
                result = {"ok": False, "method": "gemini_unavailable", "text": "", "pages": []}
        elif mime.startswith("image/"):
            if gemini is not None and gemini.available:
                prompt = (
                    "Extract all readable text from this medical image. "
                    "Return plain text only. If no text is visible, return 'NO_TEXT_FOUND'."
                )
                text = gemini.generate_text_parts([(data, mime), prompt], system_instruction=SYSTEM_GUARD)
                ok = bool(text.strip()) and text.strip() != "NO_TEXT_FOUND"
                result = {"ok": ok, "method": "gemini_vision", "text": text if ok else "", "pages": [text] if ok else []}
            else:
                result = {"ok": False, "method": "gemini_unavailable", "text": "", "pages": []}
        else:
            result = {"ok": False, "method": "unsupported", "text": "", "pages": []}
    except Exception as exc:  # noqa: BLE001
        logger.warning("document_extraction_failed: %s", type(exc).__name__)
        result = {"ok": False, "method": "error", "text": "", "pages": []}

    _EXTRACTION_CACHE[digest] = dict(result)
    return result


def _accessible_documents(bun_client, patient_id: int) -> list[dict]:
    try:
        docs = bun_client.get_json("/api/v1/documents").get("documents", [])
    except Exception:
        return []
    out = []
    for d in docs:
        if d.get("patient_id") != patient_id:
            continue
        if str(d.get("sensitivity") or "").lower() == "high":
            continue
        out.append(d)
    return out


def _eligible_for_summary(doc: dict) -> tuple[bool, str]:
    status = str(doc.get("status") or "").lower()
    if status == "approved":
        return True, "verified"
    if status == "pending":
        return True, "unverified (pending review)"
    if status == "rejected":
        return False, "rejected (excluded from facts)"
    return True, f"unverified ({status or 'unknown'})"


def build_healthcare_context(bun_client, patient_id: int, gemini: GeminiClient | None = None) -> tuple[str, list[dict]]:
    detail = {}
    try:
        detail = bun_client.get_json(f"/api/v1/patients/{patient_id}")
    except Exception:
        detail = {}
    patient = detail.get("patient", {}) or {}
    records = detail.get("records", []) or []
    docs = _accessible_documents(bun_client, patient_id)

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
            f"- Record ID {r.get('id')} | Visit {r.get('visit_date')} | Title: {r.get('title')} | "
            f"Diagnosis: {r.get('diagnosis')} | Notes: {r.get('notes')} | Doctor: {r.get('doctor_name')}"
        )

    # Patient-reported voice reports (provenance: not clinically verified).
    voice_reports = []
    try:
        vr = bun_client.get_json(f"/api/v1/patients/{patient_id}/voice-reports")
        voice_reports = vr.get("reports", []) if isinstance(vr, dict) else []
    except Exception:
        voice_reports = []
    lines.append("\nPatient-reported voice reports (NOT clinically verified):")
    if voice_reports:
        for r in voice_reports:
            lines.append(
                f"- Voice Report ID {r.get('id')} | Submitted: {r.get('submitted_at') or r.get('created_at')} | "
                f"Language: {r.get('language')} | Review status: {r.get('review_status')} | "
                f"Transcript: {str(r.get('edited_transcript') or r.get('transcript') or '')[:2000]}"
            )
            sj = r.get("structured_json")
            if sj:
                lines.append(f"  Structured (patient-reported): {str(sj)[:2000]}")
    else:
        lines.append("- None submitted.")

    lines.append("\nDocuments (authorized, sensitivity-filtered):")
    source_docs: list[dict] = []
    for d in docs:
        include_content, label = _eligible_for_summary(d)
        source_docs.append(d)
        lines.append(
            f"- Document ID {d.get('id')} | Name: {d.get('title')} ({d.get('doc_type')}) | "
            f"Status: {d.get('status')} | Verification: {label} | Created: {d.get('created_at')} | File: {d.get('file_name')}"
        )
        if not include_content:
            lines.append("  Content excluded because this document was rejected.")
            continue
        try:
            data, mime = bun_client.download(f"/api/v1/documents/{d.get('id')}/download")
        except Exception:
            data, mime = b"", ""
        mime = (mime or "").split(";")[0].strip() or d.get("mime") or ""
        if not data:
            lines.append("  Document content unavailable (download denied or failed).")
            d["_pages"] = []
            continue
        extracted = extract_document_content(gemini, data, mime) if gemini is not None else None
        if extracted is None:
            pages = _extract_pdf_pages(data) if mime == "application/pdf" else []
            if pages and any(p.strip() for p in pages):
                extracted = {"ok": True, "method": "text_pdf", "text": "\n".join(pages), "pages": pages}
            else:
                extracted = {"ok": False, "method": "pending_gemini", "text": "", "pages": []}
        d["_pages"] = extracted.get("pages", []) or []
        d["_extraction_method"] = extracted.get("method")
        if extracted.get("ok") and extracted.get("text", "").strip():
            lines.append(f"  Document text (truncated, {label}): {extracted['text'][:4000]}")
        elif extracted.get("method") == "pending_gemini":
            lines.append("  Document text extraction requires Gemini vision support; content not extracted locally.")
        else:
            lines.append(f"  Document text unavailable ({extracted.get('method')}).")

    return "\n".join(lines), source_docs


def _validate_sources(data: dict, source_docs: list[dict], records: list[dict]) -> dict:
    docs_by_id = {d.get("id"): d for d in source_docs if d.get("id") is not None}
    valid_doc_ids = set(docs_by_id)
    validated_sources = []
    for src in data.get("sources", []) or []:
        doc_id = src.get("document_id")
        if doc_id not in valid_doc_ids:
            src["document_id"] = None
            src["document_name"] = src.get("document_name") or "Unavailable source"
            src["verification_status"] = "unverified"
            src["quotation"] = ""
            src["page"] = None
            src["evidence_type"] = src.get("evidence_type") or "unverified"
            validated_sources.append(src)
            continue

        doc = docs_by_id[doc_id]
        src["document_name"] = doc.get("title") or doc.get("file_name")
        src["verification_status"] = doc.get("status")
        pages = doc.get("_pages") or []

        page = src.get("page")
        if page is not None:
            try:
                pnum = int(str(page).strip())
                if pages and (pnum < 1 or pnum > len(pages)):
                    src["page"] = None
                else:
                    src["page"] = pnum
            except (ValueError, TypeError):
                src["page"] = None

        quotation = src.get("quotation") or ""
        if quotation:
            found = False
            if src.get("page") and pages:
                idx = int(src["page"]) - 1
                if 0 <= idx < len(pages) and quotation.lower() in pages[idx].lower():
                    found = True
            if not found:
                for page_text in pages:
                    if quotation.lower() in page_text.lower():
                        found = True
                        break
            if not found:
                src["verification_status"] = "unverified"
                src["quotation"] = f"[unverified] {quotation}"

        if not src.get("evidence_type"):
            src["evidence_type"] = "document"
        validated_sources.append(src)

    data["sources"] = validated_sources
    valid_ids = [d.get("id") for d in source_docs if d.get("id") is not None]
    ids = [i for i in (data.get("source_document_ids") or []) if i in valid_ids]
    data["source_document_ids"] = ids if ids else valid_ids
    return data


def generate_healthcare_summary(gemini: GeminiClient, bun_client, patient_id: int, user: dict | None = None) -> dict:
    if not gemini.available:
        return {"error": MSG_NOT_CONFIGURED}

    context, source_docs = build_healthcare_context(bun_client, patient_id, gemini)
    detail = {}
    try:
        detail = bun_client.get_json(f"/api/v1/patients/{patient_id}")
    except Exception:
        detail = {}
    records = detail.get("records", []) or []

    try:
        result = gemini.generate_structured(
            healthcare_summary_prompt(context), HealthcareSummary, system_instruction=SYSTEM_GUARD
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("healthcare_summary_failed: %s", type(exc).__name__)
        return {"error": str(exc)}
    data = result.model_dump() if hasattr(result, "model_dump") else dict(result)
    data["generated_at"] = datetime.now(timezone.utc).isoformat()
    data["source_document_ids"] = [d.get("id") for d in source_docs if d.get("id") is not None]
    for src in data.get("sources", []):
        if not src.get("verification_status"):
            for d in source_docs:
                if d.get("id") == src.get("document_id"):
                    src["verification_status"] = d.get("status")
    data = _validate_sources(data, source_docs, records)
    return data


def build_patient_context(bun_client, patient_id: int) -> str:
    ctx, _ = build_healthcare_context(bun_client, patient_id)
    return ctx


# Backwards-compatible alias for existing callers/tests.
def summarize_patient(gemini: GeminiClient, bun_client, patient_id: int) -> dict:
    return generate_healthcare_summary(gemini, bun_client, patient_id, None)