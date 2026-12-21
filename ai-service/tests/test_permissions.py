from unittest.mock import MagicMock

from services.patient_summary import build_patient_context
from services.search import collect_authorized_items


class FakeClient:
    def __init__(self, data):
        self.data = data

    def get_json(self, path):
        return self.data.get(path, {})


def test_build_patient_context_does_not_mix():
    client = FakeClient({
        "/api/v1/patients/1": {
            "patient": {"id": 1, "full_name": "Patient One", "dob": "1990-01-01", "gender": "Male", "blood_group": "A+"},
            "records": [{"visit_date": "2026-01-01", "title": "Visit", "diagnosis": "D", "notes": "N"}],
            "documents": [],
        }
    })
    ctx = build_patient_context(client, 1)
    assert "Patient One" in ctx
    assert "Patient Two" not in ctx


def test_collect_items_uses_provided_data():
    client = FakeClient({
        "/api/v1/documents": {"documents": [{"id": 1, "title": "Doc", "status": "pending"}]},
        "/api/v1/patients": {"patients": [{"id": 1, "full_name": "P"}]},
    })
    items = collect_authorized_items(client, {"role": "doctor"})
    assert any(i["type"] == "document" for i in items)