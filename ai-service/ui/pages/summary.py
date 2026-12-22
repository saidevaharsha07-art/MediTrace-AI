"""Healthcare Summary page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import card, disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.healthcare_summary import generate_healthcare_summary, build_healthcare_context
from services.history import log_activity


def render():
    inject_css()
    st.title("Healthcare Summary")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    role = (user or {}).get("role")

    patient_id = None
    if role == "patient":
        try:
            dash = client.get_json("/api/v1/dashboard")
            patient_id = (dash.get("patient") or {}).get("id")
        except Exception:
            patient_id = None
    else:
        try:
            patients = client.get_json("/api/v1/patients").get("patients", [])
        except Exception:
            patients = []
        if patients:
            options = {f"{p.get('full_name')} (id {p.get('id')})": p.get("id") for p in patients}
            sel = st.selectbox("Select patient", list(options.keys()))
            patient_id = options[sel]

    if patient_id is None:
        st.info("No patient available.")
        return

    if st.button("Generate / Regenerate Summary"):
        with st.spinner("Generating healthcare summary..."):
            try:
                ctx = build_healthcare_context(client, patient_id)[0]
                st.text_area("Authorized context (minimal)", ctx, height=200)
                result = generate_healthcare_summary(gemini, client, patient_id, user)
                st.json(result)
                log_activity(client, "healthcare_summary", "success", gemini.model, details=f"patient_id={patient_id}")
            except Exception as exc:
                st.error(str(exc))
                log_activity(client, "healthcare_summary", "error", gemini.model, details=str(exc)[:100])
    disclaimer("AI-generated content. Not medical advice. Requires clinician verification.")