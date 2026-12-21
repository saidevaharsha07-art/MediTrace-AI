"""AI Overview page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import card, kpi, disclaimer
from auth.session import current_user, get_client
from config import load_settings, gemini_configured


def render():
    inject_css()
    st.title("AI Overview")
    st.caption("MediTrace intelligent healthcare assistant")
    user = current_user()
    settings = load_settings()
    c1, c2, c3 = st.columns(3)
    with c1:
        kpi("Gemini configured", "Yes" if gemini_configured(settings) else "No")
    with c2:
        kpi("Model", settings.gemini_model, value_class="model-value")
    with c3:
        kpi("Role", (user or {}).get("role", "—"))

    card("Welcome", f"Signed in as {(user or {}).get('name', 'Guest')}. Use the sidebar to explore AI features.")
    card("Available features", """
    <ul>
      <li>Document Intelligence</li>
      <li>Patient Insights</li>
      <li>AI Assistant</li>
      <li>Smart Search</li>
      <li>AI Analytics</li>
      <li>AI Activity History</li>
    </ul>
    """)
    disclaimer("AI features support, not replace, clinical judgment. All medical decisions require human review.")