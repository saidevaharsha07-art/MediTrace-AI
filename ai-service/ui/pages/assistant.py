"""Role-aware AI Assistant page."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from ui.components import disclaimer
from auth.session import get_client, current_user
from gemini.client import GeminiClient
from services.assistant import chat, build_context
from services.history import log_activity


def render():
    inject_css()
    st.title("AI Assistant")
    user = current_user()
    client = get_client()
    gemini = GeminiClient()
    if "chat_history" not in st.session_state:
        st.session_state["chat_history"] = []
    for h in st.session_state["chat_history"]:
        with st.chat_message(h["role"]):
            st.write(h["content"])
    msg = st.chat_input("Ask a question...")
    if msg:
        st.session_state["chat_history"].append({"role": "user", "content": msg})
        with st.chat_message("user"):
            st.write(msg)
        with st.chat_message("assistant"):
            with st.spinner("Thinking..."):
                try:
                    res = chat(gemini, client, user, msg, history=st.session_state["chat_history"])
                    answer = res.get("answer", res.get("error", "No response"))
                    st.write(answer)
                    if res.get("citations"):
                        st.caption("Citations: " + ", ".join(res["citations"]))
                    disclaimer_text = res.get("disclaimer", "")
                    if disclaimer_text:
                        st.caption(disclaimer_text)
                    st.session_state["chat_history"].append({"role": "assistant", "content": answer})
                    log_activity(client, "assistant", "success", gemini.model)
                except Exception as exc:
                    st.error(str(exc))
                    log_activity(client, "assistant", "error", gemini.model, details=str(exc)[:100])