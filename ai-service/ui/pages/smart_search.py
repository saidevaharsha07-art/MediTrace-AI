"""Smart Search page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.search import smart_search
from services.history import log_activity


def render():
    inject_css()
    st.title("Smart Search")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    q = st.text_input("Natural-language query", placeholder="Show my recent blood reports")
    if st.button("Search") and q.strip():
        with st.spinner("Searching..."):
            try:
                res = smart_search(gemini, client, user, q)
                if res.get("error"):
                    st.warning(res["error"])
                    log_activity(client, "smart_search", "error", gemini.model, details=res["error"][:100])
                else:
                    st.write(res.get("answer", ""))
                    if res.get("matches"):
                        st.dataframe(res["matches"])
                    log_activity(client, "smart_search", "success", gemini.model)
            except Exception as exc:
                st.error(str(exc))
                log_activity(client, "smart_search", "error", gemini.model, details=str(exc)[:100])
    disclaimer()