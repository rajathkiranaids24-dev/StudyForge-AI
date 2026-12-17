"""Platform Settings, Secrets Diagnostics & Deployment Info page."""

from __future__ import annotations

from typing import Any
import streamlit as st

from services.a2a_service import probe_a2a_status
from services.database_service import is_postgres
from utils.config import (
    N8N_WORKFLOW_PATH,
    get_a2a_sme_url,
    get_active_embedding_model,
    get_active_gemini_model,
    get_chroma_url,
    get_gemini_api_key,
    get_n8n_webhook_url,
    is_gemini_configured,
    mask_secret,
)
from utils.ui import render_page_header, status_badge


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Environment & Credentials",
        "Settings & Diagnostics",
        "Inspect API key configuration, database engine, A2A specialist service, and n8n workflow settings.",
    )

    with st.container(border=True):
        st.subheader("Account Profile")
        c1, c2, c3 = st.columns(3)
        c1.write(f"**Full Name:** {user['fullName']}")
        c2.write(f"**Email:** `{user['email']}`")
        c3.write(f"**Role:** {user['role'].title()} · {user['institution']}")

    st.subheader("Service Diagnostics")
    a2a = probe_a2a_status()
    n8n_url = get_n8n_webhook_url()
    chroma_url = get_chroma_url()

    d1, d2 = st.columns(2)
    with d1:
        st.markdown(
            f"""
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>Gemini AI Provider</strong>
                {status_badge("Online" if is_gemini_configured() else "Offline")}
              </div>
              <div class="sf-mono" style="font-size:0.78rem;color:#94A3B8;margin-top:8px;">
                Key: {mask_secret(get_gemini_api_key())}<br/>
                LLM Model: {get_active_gemini_model()}<br/>
                Embedding Model: {get_active_embedding_model()}
              </div>
            </div>
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>A2A Subject Matter Expert</strong>
                {status_badge("Online" if a2a["online"] else "Offline")}
              </div>
              <div class="sf-mono" style="font-size:0.78rem;color:#94A3B8;margin-top:8px;">
                Mode: {a2a["mode"]}<br/>
                Card URL: {a2a["cardUrl"]}<br/>
                External A2A_SME_URL: {get_a2a_sme_url() or "Not set (in-process A2A active)"}
              </div>
            </div>
            """,
            unsafe_allow_html=True,
        )
    with d2:
        st.markdown(
            f"""
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>Database &amp; Vector Store</strong>
                {status_badge("Online")}
              </div>
              <div class="sf-mono" style="font-size:0.78rem;color:#94A3B8;margin-top:8px;">
                Database Engine: {"PostgreSQL (DATABASE_URL)" if is_postgres() else "SQLite (./data/studyforge.db)"}<br/>
                Vector Index: DB Cosine Similarity<br/>
                ChromaDB: {chroma_url or "Not configured"}
              </div>
            </div>
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>n8n Workflow Integration</strong>
                {status_badge("Online" if n8n_url else "Warning")}
              </div>
              <div class="sf-mono" style="font-size:0.78rem;color:#94A3B8;margin-top:8px;">
                Webhook: {mask_secret(n8n_url) if n8n_url else "Not configured (Python pipeline active)"}
              </div>
            </div>
            """,
            unsafe_allow_html=True,
        )

    if N8N_WORKFLOW_PATH.exists():
        st.download_button(
            "Download Importable n8n Workflow JSON",
            data=N8N_WORKFLOW_PATH.read_bytes(),
            file_name="studyforge-n8n-workflow.json",
            mime="application/json",
        )

    with st.expander("Session Runtime API Key Override (Optional, stored in memory only)"):
        st.caption(
            "For Streamlit Cloud deployments, configure secrets in App Settings → Secrets (see `.streamlit/secrets.toml.example`). "
            "You may also supply a temporary session key here without writing it to disk."
        )
        with st.form("runtime_secret_form"):
            tmp_key = st.text_input("GEMINI_API_KEY (Session Only)", type="password")
            tmp_model = st.text_input("GEMINI_MODEL", value=get_active_gemini_model())
            apply_btn = st.form_submit_button("Apply to Current Session")
        if apply_btn:
            overrides = st.session_state.setdefault("_env_overrides", {})
            if tmp_key.strip():
                overrides["GEMINI_API_KEY"] = tmp_key.strip()
            if tmp_model.strip():
                overrides["GEMINI_MODEL"] = tmp_model.strip()
            st.success("Updated session runtime configuration.")
            st.rerun()

    with st.expander("Inspect Live A2A Agent Card"):
        st.json(a2a.get("card", {}))
