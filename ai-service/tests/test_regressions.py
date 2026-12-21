"""Regression tests for defects found during the Phase 2 audit."""

from unittest.mock import MagicMock


def test_bun_client_imports_without_circular_error():
    from auth.bun_client import BunClient

    client = BunClient("http://127.0.0.1:3000")
    assert client.base_url == "http://127.0.0.1:3000"


def test_smart_search_without_gemini_returns_error():
    from gemini.client import GeminiClient
    from services.search import smart_search

    gemini = GeminiClient(api_key=None)
    res = smart_search(gemini, MagicMock(), {"role": "doctor"}, "blood reports")
    assert "error" in res and "not configured" in res["error"].lower()


def test_analytics_without_gemini_returns_warning_and_stats():
    from gemini.client import GeminiClient
    from services.analytics import analytics

    bun = MagicMock()
    bun.get_json.side_effect = lambda path: {
        "/api/v1/dashboard": {"counts": {"patients": 1}, "docsByStatus": {"pending": 0}},
        "/api/v1/documents": {"documents": []},
        "/api/v1/patients": {"patients": []},
    }.get(path, {})
    gemini = GeminiClient(api_key=None)
    res = analytics(gemini, bun, {"role": "admin"})
    assert "warning" in res
    assert "stats" in res


def test_assistant_without_gemini_returns_error():
    from gemini.client import GeminiClient
    from services.assistant import chat

    gemini = GeminiClient(api_key=None)
    res = chat(gemini, MagicMock(), {"role": "patient"}, "hello")
    assert "error" in res
