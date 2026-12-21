"""Document Intelligence page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import card, disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.document_intelligence import analyze_document, extract_pdf_text
from services.categorization import categorize_document
from services.history import log_activity
from config import load_settings


def render():
    inject_css()
    st.title("Document Intelligence")
    st.caption("Upload a medical report for AI analysis (authorized users only).")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    uploaded = st.file_uploader("Upload PDF or image", type=["pdf", "png", "jpg", "jpeg", "webp"])
    max_bytes = load_settings().max_upload_bytes
    if uploaded is not None:
        data = uploaded.read()
        if len(data) > max_bytes:
            st.error("File too large.")
            return
        mime = uploaded.type or "application/octet-stream"
        if st.button("Analyze document"):
            with st.spinner("Analyzing..."):
                try:
                    result = analyze_document(gemini, data, mime)
                    st.json(result)
                    status = "error" if result.get("error") else "success"
                    log_activity(client, "document_intelligence", status, gemini.model, details=f"mime={mime}")
                except Exception as exc:
                    st.error(str(exc))
                    log_activity(client, "document_intelligence", "error", gemini.model, details=str(exc)[:100])
        # categorization from extracted text
        if mime == "application/pdf":
            text = extract_pdf_text(data)
            if text.strip() and st.button("Categorize document"):
                with st.spinner("Categorizing..."):
                    try:
                        cat = categorize_document(gemini, text)
                        st.json(cat)
                        status = "error" if cat.get("error") else "success"
                        log_activity(client, "categorization", status, gemini.model)
                    except Exception as exc:
                        st.error(str(exc))
                        log_activity(client, "categorization", "error", gemini.model, details=str(exc)[:100])
    disclaimer()