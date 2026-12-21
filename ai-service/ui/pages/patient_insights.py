"""Patient Insights page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import card, disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.patient_summary import summarize_patient, build_patient_context
from services.history import log_activity


def render():
    inject_css()
    st.title("Patient Insights")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    role = (user or {}).get("role")
    patient_id = None
    if role == "patient":
        # get own patient id from dashboard
        try:
            dash = client.get_json("/api/v1/dashboard")
            pid = (dash.get("patient") or {}).get("id")
            patient_id = pid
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
    if st.button("Generate summary"):
        with st.spinner("Summarizing..."):
            try:
                ctx = build_patient_context(client, patient_id)
                st.text_area("Authorized context (minimal)", ctx, height=200)
                result = summarize_patient(gemini, client, patient_id)
                st.json(result)
                log_activity(client, "patient_summary", "success", gemini.model, details=f"patient_id={patient_id}")
            except Exception as exc:
                st.error(str(exc))
                log_activity(client, "patient_summary", "error", gemini.model, details=str(exc)[:100])
    disclaimer()