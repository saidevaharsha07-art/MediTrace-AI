from unittest.mock import MagicMock

from services.healthcare_summary import (
    _accessible_documents,
    _eligible_for_summary,
    _validate_sources,
    build_patient_context,
    extract_document_content,
)


class FakeClient:
    def __init__(self, data):
        self.data = data

    def get_json(self, path):
        return self.data.get(path, {})

    def download(self, path):
        return (b"", "application/pdf")


def test_accessible_documents_filters_high():
    client = FakeClient({
        "/api/v1/documents": {"documents": [
            {"id": 1, "patient_id": 5, "sensitivity": "normal"},
            {"id": 2, "patient_id": 5, "sensitivity": "high"},
            {"id": 3, "patient_id": 6, "sensitivity": "normal"},
        ]}
    })
    docs = _accessible_documents(client, 5)
    assert [d["id"] for d in docs] == [1]


def test_eligible_for_summary_statuses():
    assert _eligible_for_summary({"status": "approved"}) == (True, "verified")
    assert _eligible_for_summary({"status": "pending"})[1].startswith("unverified")
    assert _eligible_for_summary({"status": "rejected"}) == (False, "rejected (excluded from facts)")


def test_build_patient_context_returns_string():
    client = FakeClient({
        "/api/v1/patients/1": {
            "patient": {"id": 1, "full_name": "Patient One", "dob": "1990-01-01", "gender": "Male", "blood_group": "A+"},
            "records": [{"visit_date": "2026-01-01", "title": "Visit", "diagnosis": "D", "notes": "N", "doctor_name": "Dr X"}],
        },
        "/api/v1/documents": {"documents": []},
    })
    ctx = build_patient_context(client, 1)
    assert "Patient One" in ctx


def test_validate_sources_removes_invalid_and_unverified_quotation():
    source_docs = [{"id": 1, "title": "Doc", "status": "approved", "_pages": ["Hello world"]}]
    data = {
        "sources": [
            {"document_id": 999, "quotation": "nope", "page": 5},
            {"document_id": 1, "quotation": "not present", "page": 1},
            {"document_id": 1, "quotation": "Hello world", "page": 1},
        ],
        "source_document_ids": [999, 1],
    }
    out = _validate_sources(data, source_docs, [])
    assert out["sources"][0]["document_id"] is None
    assert out["sources"][1]["verification_status"] == "unverified"
    assert "[unverified]" in out["sources"][1]["quotation"]
    assert out["sources"][2]["verification_status"] == "approved"
    assert out["source_document_ids"] == [1]


def test_extract_document_content_unsupported_mime():
    gemini = MagicMock()
    gemini.available = False
    res = extract_document_content(gemini, b"data", "text/plain")
    assert res["ok"] is False
    assert res["method"] == "unsupported"
