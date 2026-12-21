"""AI Activity History page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from auth.session import get_client, current_user


def render():
    inject_css()
    st.title("AI Activity History")
    client = get_client()
    try:
        data = client.get_json("/api/v1/ai/activity")
        rows = data.get("items", [])
        if rows:
            st.dataframe(rows)
        else:
            st.info("No AI activity recorded yet.")
    except Exception as exc:
        st.warning(f"Could not load history: {exc}")