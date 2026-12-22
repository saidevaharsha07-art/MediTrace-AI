from unittest.mock import MagicMock

from gemini.client import GeminiError
from services.healthcare_summary import generate_healthcare_summary


class FakeClient:
    def __init__(self, detail, docs, files=None):
        self.detail = detail
        self.docs = docs
        self.files = files or {}

    def get_json(self, path):
        if path.startswith("/api/v1/patients/"):
            return self.detail
        if path == "/api/v1/documents":
            return {"documents": self.docs}
        return {}

    def download(self, path):
        doc_id = int(path.split("/")[4])
        return self.files.get(doc_id, (b"", "application/pdf"))


def _summary_payload():
    return {
        "patient_overview": {"identity": "Test Patient", "record_id": "1", "total_visits": 2},
        "visit_timeline": [
            {"visit_date": "2025-01-01", "reason": "First"},
            {"visit_date": "2025-06-01", "reason": "Second"},
        ],
        "medical_history": {"current_diagnoses": ["Hypertension"]},
        "medications": {"current": [], "historical": [], "discontinued": [], "changes": [], "conflicts": []},
        "investigations": {"results": [], "trends": [], "missing": ["No labs"]},
        "clinical_summary": {},
        "sources": [],
        "missing_information": ["No dates"],
        "conflicting_information": [],
    }


def _fake_gemini(payload=None, error=None):
    g = MagicMock()
    g.available = True
    if error:
        g.generate_structured.side_effect = error
    else:
        result = MagicMock()
        result.model_dump.return_value = payload or _summary_payload()
        g.generate_structured.return_value = result
    return g


def test_generation_orders_visits_and_preserves_metadata():
    client = FakeClient(
        {"patient": {"id": 1, "full_name": "Test Patient"}, "records": [
            {"id": 1, "visit_date": "2025-01-01", "title": "A", "diagnosis": "D", "notes": "N"},
            {"id": 2, "visit_date": "2025-06-01", "title": "B", "diagnosis": "D", "notes": "N"},
        ]},
        [{"id": 10, "patient_id": 1, "title": "Doc", "status": "approved", "sensitivity": "normal"}],
    )
    out = generate_healthcare_summary(_fake_gemini(), client, 1)
    assert "error" not in out
    assert out["generated_at"]
    assert out["source_document_ids"] == [10]
    assert out["visit_timeline"][0]["visit_date"] == "2025-01-01"


def test_generation_excludes_high_sensitivity_documents():
    client = FakeClient(
        {"patient": {"id": 1, "full_name": "P"}, "records": []},
        [
            {"id": 10, "patient_id": 1, "title": "Normal", "status": "approved", "sensitivity": "normal"},
            {"id": 11, "patient_id": 1, "title": "Secret", "status": "approved", "sensitivity": "high"},
        ],
    )
    out = generate_healthcare_summary(_fake_gemini(), client, 1)
    assert out["source_document_ids"] == [10]


def test_generation_rejected_document_content_excluded():
    client = FakeClient(
        {"patient": {"id": 1, "full_name": "P"}, "records": []},
        [{"id": 10, "patient_id": 1, "title": "Rejected", "status": "rejected", "sensitivity": "normal"}],
    )
    out = generate_healthcare_summary(_fake_gemini(), client, 1)
    assert out["source_document_ids"] == [10]


def test_generation_handles_empty_history():
    client = FakeClient({"patient": {"id": 1, "full_name": "P"}, "records": []}, [])
    out = generate_healthcare_summary(_fake_gemini(), client, 1)
    assert "error" not in out
    assert out["source_document_ids"] == []


def test_generation_gemini_failure_returns_error():
    client = FakeClient({"patient": {"id": 1, "full_name": "P"}, "records": []}, [])
    out = generate_healthcare_summary(_fake_gemini(error=GeminiError("Gemini request timed out.")), client, 1)
    assert "error" in out
    assert "timed out" in out["error"]


def test_generation_unavailable_gemini():
    g = MagicMock()
    g.available = False
    client = FakeClient({"patient": {"id": 1, "full_name": "P"}, "records": []}, [])
    out = generate_healthcare_summary(g, client, 1)
    assert "error" in out
