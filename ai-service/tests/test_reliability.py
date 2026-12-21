"""Reliability tests for Gemini retries, friendly errors and activity keys."""

from unittest.mock import MagicMock

import httpx
import pytest
from google.genai import errors as genai_errors
from pydantic import BaseModel

from auth.bun_client import BunClient, BunUnavailableError, MSG_BACKEND_UNAVAILABLE
from gemini.client import (
    GeminiClient,
    GeminiError,
    MSG_INVALID_KEY,
    MSG_INVALID_REQUEST,
    MSG_QUOTA,
    MSG_TIMEOUT,
    MSG_UNAVAILABLE,
)
from services.history import log_activity, make_activity_key


class Sample(BaseModel):
    answer: str


def api_error(code, message, headers=None, status=None):
    response_json = {"error": {"code": code, "message": message, "status": status or ""}}
    response = None
    if headers is not None:
        response = httpx.Response(
            code, headers=headers, request=httpx.Request("POST", "https://example.test/gemini"),
        )
    return genai_errors.APIError(code, response_json, response=response)


def make_client(max_retries=2, total_timeout=30):
    c = GeminiClient(api_key="fake-key", model="test-model", fallback_model="",
                     timeout=5, max_retries=max_retries, total_timeout=total_timeout)
    c._client = MagicMock()
    c._sleep = MagicMock()
    c._rand = lambda a, b: 0.1
    return c


def test_503_retries_are_bounded_and_backoff_increases():
    c = make_client(max_retries=2)
    c._client.models.generate_content.side_effect = api_error(503, "high demand", status="UNAVAILABLE")
    with pytest.raises(GeminiError) as info:
        c.generate_text("hello")
    assert str(info.value) == MSG_UNAVAILABLE
    assert c._client.models.generate_content.call_count == 3
    delays = [call.args[0] for call in c._sleep.call_args_list]
    assert delays == [0.6, 1.1]


def test_503_succeeds_after_retry():
    c = make_client(max_retries=2)
    ok = MagicMock()
    ok.text = "recovered"
    c._client.models.generate_content.side_effect = [
        api_error(503, "high demand", status="UNAVAILABLE"), ok,
    ]
    assert c.generate_text("hello") == "recovered"
    assert c._client.models.generate_content.call_count == 2


def test_429_respects_retry_after_header():
    c = make_client(max_retries=2)
    ok = MagicMock()
    ok.text = "ok"
    c._client.models.generate_content.side_effect = [
        api_error(429, "rate limited", headers={"Retry-After": "3.5"}, status="RESOURCE_EXHAUSTED"), ok,
    ]
    assert c.generate_text("hello") == "ok"
    c._sleep.assert_called_once_with(3.5)


def test_429_without_retry_after_uses_backoff_and_reports_quota():
    c = make_client(max_retries=1)
    c._client.models.generate_content.side_effect = api_error(429, "quota", status="RESOURCE_EXHAUSTED")
    with pytest.raises(GeminiError) as info:
        c.generate_text("hello")
    assert str(info.value) == MSG_QUOTA
    assert c._client.models.generate_content.call_count == 2
    c._sleep.assert_called_once_with(0.6)


def test_retry_after_beyond_total_timeout_stops_without_waiting():
    c = make_client(max_retries=2, total_timeout=1)
    c._client.models.generate_content.side_effect = api_error(
        429, "quota", headers={"Retry-After": "3600"}, status="RESOURCE_EXHAUSTED",
    )
    with pytest.raises(GeminiError) as info:
        c.generate_text("hello")
    assert str(info.value) == MSG_QUOTA
    assert c._client.models.generate_content.call_count == 1
    c._sleep.assert_not_called()


def test_network_timeout_retries_are_limited():
    c = make_client(max_retries=1)
    c._client.models.generate_content.side_effect = httpx.ReadTimeout("slow")
    with pytest.raises(GeminiError) as info:
        c.generate_text("hello")
    assert str(info.value) == MSG_TIMEOUT
    assert c._client.models.generate_content.call_count == 2
    assert c._sleep.call_count == 1


def test_invalid_api_key_is_not_retried():
    c = make_client(max_retries=3)
    c._client.models.generate_content.side_effect = api_error(
        400, "API key not valid. Please pass a valid API key.", status="INVALID_ARGUMENT",
    )
    with pytest.raises(GeminiError) as info:
        c.generate_text("hello")
    assert str(info.value) == MSG_INVALID_KEY
    assert c._client.models.generate_content.call_count == 1
    c._sleep.assert_not_called()


def test_invalid_request_schema_is_not_retried():
    c = make_client(max_retries=3)
    c._client.models.generate_content.side_effect = api_error(
        400, "additionalProperties is not supported", status="INVALID_ARGUMENT",
    )
    with pytest.raises(GeminiError) as info:
        c.generate_structured("hello", Sample)
    assert str(info.value) == MSG_INVALID_REQUEST
    assert c._client.models.generate_content.call_count == 1
    c._sleep.assert_not_called()


def test_retry_count_is_clamped_to_hard_limit():
    c = GeminiClient(api_key="fake", max_retries=99)
    assert c.max_retries == 3
    c._client = MagicMock()
    c._sleep = MagicMock()
    c._client.models.generate_content.side_effect = api_error(503, "down", status="UNAVAILABLE")
    with pytest.raises(GeminiError):
        c.generate_text("hello")
    assert c._client.models.generate_content.call_count == 4


def test_api_key_is_redacted_in_logs(caplog):
    c = make_client(max_retries=0)
    c._client.models.generate_content.side_effect = api_error(
        503, "failed with key fake-key", status="UNAVAILABLE",
    )
    with caplog.at_level("WARNING"):
        with pytest.raises(GeminiError):
            c.generate_text("sensitive medical text")
    joined = " ".join(r.getMessage() for r in caplog.records)
    assert "fake-key" not in joined
    assert "sensitive medical text" not in joined


def test_backend_unavailable_has_friendly_message(monkeypatch):
    client = BunClient("http://127.0.0.1:9")
    def fail(*args, **kwargs):
        raise httpx.ConnectError("refused")
    import requests
    monkeypatch.setattr(client.session, "request", MagicMock(side_effect=requests.ConnectionError("refused")))
    with pytest.raises(BunUnavailableError) as info:
        client.get_json("/api/v1/dashboard")
    assert str(info.value) == MSG_BACKEND_UNAVAILABLE


def test_activity_key_is_stable_and_contains_no_raw_text():
    key1 = make_activity_key("document_intelligence", 7, "analyze-abc", "success")
    key2 = make_activity_key("document_intelligence", 7, "analyze-abc", "success")
    key3 = make_activity_key("document_intelligence", 7, "analyze-abc", "error")
    assert key1 == key2
    assert key1 != key3
    assert "analyze" not in key1


def test_log_activity_sends_idempotency_key_without_medical_content():
    client = MagicMock()
    log_activity(client, "document_intelligence", "success", "model-x",
                 details="mime=application/pdf", activity_key="opaque-key-123")
    payload = client.post_json.call_args.args[1]
    assert payload["activity_key"] == "opaque-key-123"
    assert "document_content" not in payload
    assert payload["details"] == "mime=application/pdf"
