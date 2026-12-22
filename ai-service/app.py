"""MediTrace AI service (Streamlit entrypoint)."""

from __future__ import annotations

import streamlit as st

from ui.styles import inject_css
from auth.session import is_authenticated, login, logout, current_user, get_client
from config import load_settings, validate_startup

PAGES = {
    "AI Overview": "ui.pages.overview",
    "Document Intelligence": "ui.pages.document_intelligence",
    "Patient Insights": "ui.pages.patient_insights",
    "Healthcare Summary": "ui.pages.summary",
    "AI Assistant": "ui.pages.assistant",
    "Smart Search": "ui.pages.smart_search",
    "AI Analytics": "ui.pages.analytics",
    "AI Activity History": "ui.pages.history",
}


def main():
    st.set_page_config(page_title="MediTrace AI", page_icon="🩺", layout="wide")
    inject_css()
    settings = load_settings()
    for w in validate_startup(settings):
        st.warning(w)

    if not is_authenticated():
        st.title("MediTrace AI — Sign in")
        st.caption("Use your MediTrace account credentials.")
        with st.form("login"):
            email = st.text_input("Email")
            password = st.text_input("Password", type="password")
            submitted = st.form_submit_button("Sign in")
        if submitted:
            try:
                login(email, password)
                st.success("Signed in.")
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
        return

    user = current_user()
    st.sidebar.title("MediTrace AI")
    st.sidebar.caption(f"{user.get('name')} · {user.get('role')}")
    choice = st.sidebar.radio("Navigate", list(PAGES.keys()))
    if st.sidebar.button("Sign out"):
        logout()
        st.rerun()

    module_name = PAGES[choice]
    import importlib

    mod = importlib.import_module(module_name)
    mod.render()


if __name__ == "__main__":
    main()