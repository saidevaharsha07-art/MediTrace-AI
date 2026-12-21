"""AI Analytics page."""

from __future__ import annotations

import streamlit as st
import plotly.express as px

from ui.styles import inject_css
from ui.components import kpi, disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.analytics import analytics


def render():
    inject_css()
    st.title("AI Analytics")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    if st.button("Load analytics"):
        with st.spinner("Loading..."):
            try:
                res = analytics(gemini, client, user)
                if res.get("warning"):
                    st.warning(res["warning"])
                stats = res["stats"]
                c1, c2, c3 = st.columns(3)
                with c1:
                    kpi("Total patients", stats.get("total_patients", 0))
                with c2:
                    kpi("Total documents", stats.get("total_documents", 0))
                with c3:
                    kpi("Pending docs", stats.get("docs_by_status", {}).get("pending", 0))
                # doc type distribution
                dt = stats.get("doc_type_counts", {})
                if dt:
                    fig = px.pie(names=list(dt.keys()), values=list(dt.values()), title="Document category distribution")
                    st.plotly_chart(fig, use_container_width=True)
                # registration trend
                reg = stats.get("patient_registrations_by_month", {})
                if reg:
                    fig2 = px.bar(x=list(reg.keys()), y=list(reg.values()), title="Patient registration trend")
                    st.plotly_chart(fig2, use_container_width=True)
                # docs by status
                ds = stats.get("docs_by_status", {})
                if ds:
                    fig3 = px.bar(x=list(ds.keys()), y=list(ds.values()), title="Document verification statistics")
                    st.plotly_chart(fig3, use_container_width=True)
                exp = res.get("explanation")
                if exp:
                    st.subheader("AI interpretation")
                    st.write(exp.get("summary"))
                    for t in exp.get("trends", []):
                        st.write("- " + t)
                    for c in exp.get("caveats", []):
                        st.caption(c)
                disclaimer("Statistics are from the MediTrace database. AI interpretations are generated.")
            except Exception as exc:
                st.error(str(exc))