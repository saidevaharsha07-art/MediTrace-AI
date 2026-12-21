from services.analytics import compute_stats


class FakeClient:
    def __init__(self, data):
        self.data = data
    def get_json(self, path):
        return self.data.get(path, {})


def test_compute_stats_counts():
    client = FakeClient({
        "/api/v1/dashboard": {"counts": {"patients": 2}, "docsByStatus": {"pending": 1}},
        "/api/v1/documents": {"documents": [{"doc_type": "Lab Report"}, {"doc_type": "Lab Report"}, {"doc_type": "Imaging"}]},
        "/api/v1/patients": {"patients": [{"created_at": "2026-01-15"}, {"created_at": "2026-02-10"}]},
    })
    stats = compute_stats(client, {"role": "admin"})
    assert stats["doc_type_counts"]["Lab Report"] == 2
    assert stats["total_documents"] == 3
    assert stats["total_patients"] == 2