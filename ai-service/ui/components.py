"""Reusable UI components."""

from __future__ import annotations

import streamlit as st


def card(title: str, body: str = "", key: str | None = None):
    html = f"<div class='med-card'><h4 style='margin:0 0 8px'>{title}</h4><div>{body}</div></div>"
    st.markdown(html, unsafe_allow_html=True)


def kpi(label: str, value, value_class: str = ""):
    cls = f"value {value_class}".strip()
    st.markdown(f"<div class='med-kpi'><div class='{cls}'>{value}</div><div class='label'>{label}</div></div>", unsafe_allow_html=True)


def disclaimer(text: str = "AI-generated content. Not medical advice. Requires human review."):
    st.markdown(f"<div class='ai-disclaimer'>{text}</div>", unsafe_allow_html=True)


def badge(text: str):
    st.markdown(f"<span class='med-badge'>{text}</span>", unsafe_allow_html=True)