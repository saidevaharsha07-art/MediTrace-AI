from gemini.schemas import DocumentCategory


def test_valid_category():
    c = DocumentCategory(category="Laboratory Report", confidence=0.9, rationale="r")
    assert c.category == "Laboratory Report"


def test_confidence_bounds():
    import pytest
    with pytest.raises(Exception):
        DocumentCategory(category="Other Medical Document", confidence=1.5, rationale="r")