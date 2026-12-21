"""Document Intelligence page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import card, disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.document_intelligence import analyze_document, extract_pdf_text, document_request_key
from services.categorization import categorize_document
from services.history import log_activity, make_activity_key
from config import load_settings


def render():
    inject_css()
    st.title("Document Intelligence")
    st.caption("Upload a medical report for AI analysis (authorized users only).")
    user = current_user()
    user_id = (user or {}).get("id")
    client = get_client()
    gemini = GeminiClient()
    uploaded = st.file_uploader("Upload PDF or image", type=["pdf", "png", "jpg", "jpeg", "webp"])
    max_bytes = load_settings().max_upload_bytes
    if uploaded is not None:
        data = uploaded.read()
        if len(data) > max_bytes:
            st.error("File too large. Maximum size is 10 MB.")
            return
        mime = uploaded.type or "application/octet-stream"
        analysis_cache = st.session_state.setdefault("doc_analysis_cache", {})
        doc_key = document_request_key(data, mime, "analyze")
        if st.button("Analyze document"):
            if doc_key in analysis_cache:
                st.info("This document was already analyzed in this session.")
                st.json(analysis_cache[doc_key])
            else:
                with st.spinner("Analyzing..."):
                    try:
                        result = analyze_document(gemini, data, mime)
                        status = "error" if result.get("error") else "success"
                        if status == "error":
                            st.error(result["error"])
                        else:
                            analysis_cache[doc_key] = result
                            st.json(result)
                        log_activity(
                            client, "document_intelligence", status, gemini.model,
                            details=f"mime={mime}",
                            activity_key=make_activity_key("document_intelligence", user_id, doc_key, status),
                        )
                    except Exception as exc:
                        st.error(str(exc))
                        status = "error"
                        log_activity(
                            client, "document_intelligence", status, gemini.model,
                            details=type(exc).__name__,
                            activity_key=make_activity_key("document_intelligence", user_id, doc_key, status),
                        )
        # categorization from extracted text
        if mime == "application/pdf":
            text = extract_pdf_text(data)
            if text.strip():
                cat_cache = st.session_state.setdefault("doc_category_cache", {})
                cat_key = document_request_key(data, mime, "categorize")
                if st.button("Categorize document"):
                    if cat_key in cat_cache:
                        st.info("This document was already categorized in this session.")
                        st.json(cat_cache[cat_key])
                    else:
                        with st.spinner("Categorizing..."):
                            try:
                                cat = categorize_document(gemini, text)
                                status = "error" if cat.get("error") else "success"
                                if status == "error":
                                    st.error(cat["error"])
                                else:
                                    cat_cache[cat_key] = cat
                                    st.json(cat)
                                log_activity(
                                    client, "categorization", status, gemini.model,
                                    activity_key=make_activity_key("categorization", user_id, cat_key, status),
                                )
                            except Exception as exc:
                                st.error(str(exc))
                                status = "error"
                                log_activity(
                                    client, "categorization", status, gemini.model,
                                    details=type(exc).__name__,
                                    activity_key=make_activity_key("categorization", user_id, cat_key, status),
                                )
    disclaimer()
