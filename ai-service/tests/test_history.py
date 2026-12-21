from unittest.mock import MagicMock

from services.history import log_activity


def test_log_activity_swallows_errors():
    client = MagicMock()
    client.post_json.side_effect = Exception("boom")
    # should not raise
    log_activity(client, "assistant", "success", "m")
    assert client.post_json.called


def test_log_activity_payload_no_raw_docs():
    client = MagicMock()
    log_activity(client, "assistant", "success", "m", details="short")
    args = client.post_json.call_args
    payload = args[0][1] if args[0] else args[1].get("payload", {})
    # payload should not contain large medical content keys
    assert "document_content" not in payload