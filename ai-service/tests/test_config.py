import os
from config import load_settings, gemini_configured, validate_startup


def test_gemini_configured_false_without_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    s = load_settings()
    assert gemini_configured(s) is False


def test_validate_startup_warns_without_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    s = load_settings()
    warns = validate_startup(s)
    assert any("GEMINI_API_KEY" in w for w in warns)


def test_model_default(monkeypatch):
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    s = load_settings()
    assert s.gemini_model == "gemini-3.5-flash-lite"