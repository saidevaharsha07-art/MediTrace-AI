"""Streamlit-facing session helpers."""

from __future__ import annotations

import streamlit as st

from .bun_client import BunClient


def get_client() -> BunClient:
    if "bun_client" not in st.session_state:
        from config import load_settings

        settings = load_settings()
        st.session_state["bun_client"] = BunClient(settings.bun_base_url)
    return st.session_state["bun_client"]


def is_authenticated() -> bool:
    return bool(st.session_state.get("user"))


def current_user() -> dict | None:
    return st.session_state.get("user")


def login(email: str, password: str) -> dict:
    client = get_client()
    data = client.login(email, password)
    user = data.get("user")
    st.session_state["user"] = user
    st.session_state["demo_mode"] = data.get("demoMode", False)
    return user


def logout() -> None:
    try:
        get_client().logout()
    except Exception:
        pass
    for k in ("user", "bun_client"):
        st.session_state.pop(k, None)