MEDICAL_CSS = """
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Fraunces:opsz,wght@9..144,500;9..144,700&display=swap');

:root {
  --green: #215c47;
  --ink: #172f26;
  --surface: #fffefa;
  --muted: #5a6b63;
  --card: #ffffff;
  --border: #e6efe9;
}

html, body, [class*="css"] {
  font-family: 'DM Sans', system-ui, sans-serif;
  color: var(--ink);
}

.stApp {
  background: linear-gradient(180deg, #f4faf6 0%, #fffefa 100%);
}

h1, h2, h3, h4, h5, h6 {
  font-family: 'Fraunces', Georgia, serif;
  color: var(--ink) !important;
  letter-spacing: -0.01em;
}

.stApp p, .stApp li, .stApp label, .stApp [data-testid="stMarkdownContainer"] {
  color: var(--ink);
}

[data-testid="stSidebar"] h1, [data-testid="stSidebar"] h2, [data-testid="stSidebar"] h3,
[data-testid="stSidebar"] p, [data-testid="stSidebar"] label, [data-testid="stSidebar"] span {
  color: var(--ink) !important;
}

[data-testid="stSidebar"] .stButton > button,
[data-testid="stSidebar"] .stButton > button p,
.stApp .stButton > button,
.stApp .stButton > button p,
.stApp [data-testid="stFormSubmitButton"] > button,
.stApp [data-testid="stFormSubmitButton"] > button p {
  color: #fffefa !important;
}

.stApp [data-testid="stFormSubmitButton"] > button {
  background: var(--green) !important;
  border: none !important;
  border-radius: 10px;
  font-weight: 600;
  padding: 0.5rem 1.1rem;
}

.med-kpi .value { color: var(--green) !important; }

.med-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 20px 22px;
  box-shadow: 0 4px 18px rgba(23,47,38,0.06);
  margin-bottom: 14px;
}

.med-kpi {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 16px;
  min-height: 118px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  text-align: center;
  box-shadow: 0 2px 10px rgba(23,47,38,0.05);
}

.med-kpi .value { font-size: 1.9rem; font-weight: 700; color: var(--green); font-family: 'Fraunces', serif; }
.med-kpi .value.model-value { font-size: clamp(1rem, 1.4vw, 1.5rem); white-space: nowrap; }
.med-kpi .label { font-size: 0.82rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }

.med-badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: #e8f3ee;
  color: var(--green);
}

.stButton > button {
  background: var(--green);
  color: #fffefa;
  border: none;
  border-radius: 10px;
  font-weight: 600;
  padding: 0.5rem 1.1rem;
  transition: transform 0.08s ease, box-shadow 0.15s ease;
}
.stButton > button:hover { transform: translateY(-1px); box-shadow: 0 6px 16px rgba(33,92,71,0.25); }

[data-testid="stSidebar"] {
  background: #f0f7f3;
  border-right: 1px solid var(--border);
}

.ai-disclaimer {
  font-size: 0.8rem;
  color: var(--muted);
  font-style: italic;
  border-left: 3px solid var(--green);
  padding-left: 10px;
  margin-top: 8px;
}

@media (max-width: 900px) {
  .med-kpi .value,
  .med-kpi .value.model-value { font-size: 1.45rem; white-space: nowrap; }
  .med-card { padding: 16px; }
  .stApp [data-testid="stHorizontalBlock"] { flex-wrap: wrap; gap: 10px; }
  .stApp [data-testid="stHorizontalBlock"] > [data-testid="stColumn"] {
    flex: 1 1 100% !important;
    width: 100% !important;
    min-width: 100% !important;
  }
}
</style>
"""

def inject_css():
    import streamlit as st
    st.markdown(MEDICAL_CSS, unsafe_allow_html=True)