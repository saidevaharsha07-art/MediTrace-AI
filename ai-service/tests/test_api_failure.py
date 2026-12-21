from unittest.mock import MagicMock

from gemini.client import GeminiClient, GeminiError


def test_structured_failure_raises():
    c = GeminiClient(api_key="fake", fallback_model=None)
    c._client = MagicMock()
    c._client.models.generate_content.side_effect = Exception("timeout")
    try:
        c.generate_structured("p", dict)
        assert False
    except GeminiError:
        assert True


def test_fallback_used():
    c = GeminiClient(api_key="fake", model="m1", fallback_model="m2")
    c._client = MagicMock()
    # first call fails, second succeeds
    ok = MagicMock()
    ok.parsed = {"x": 1}
    c._client.models.generate_content.side_effect = [Exception("boom"), ok]
    from pydantic import BaseModel
    class S(BaseModel):
        x: int
    res = c.generate_structured("p", S)
    assert res is not None