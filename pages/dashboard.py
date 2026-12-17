"""Dashboard page — overview KPIs, study packages, and live service health."""

from __future__ import annotations

from typing import Any
import pandas as pd
import streamlit as st

from pages import navigate_to
from services.a2a_service import probe_a2a_status
from services.database_service import is_postgres, list_documents_for_user, list_packages_for_user
from utils.config import (
    get_active_embedding_model,
    get_active_gemini_model,
    get_chroma_url,
    get_n8n_webhook_url,
    is_gemini_configured,
)
from utils.helpers import format_datetime
from utils.ui import render_metric_card, render_page_header, status_badge


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Workspace Overview",
        f"Welcome back, {user['fullName']}",
        (
            "Manage course materials, monitor multi-agent verification, and approve study packages."
            if user["role"] == "teacher"
            else "Upload your study materials to generate notes and quizzes, or take published assessments."
        ),
    )

    if not is_gemini_configured():
        st.warning(
            "**GEMINI_API_KEY is not configured.** Document upload & text extraction work right away; "
            "configure `GEMINI_API_KEY` in `.streamlit/secrets.toml`, `.env`, or **Settings** to run RAG embeddings, "
            "study notes, quiz generation, and accuracy verification."
        )

    docs = list_documents_for_user(user)
    packages = list_packages_for_user(user)
    awaiting = [p for p in packages if p["status"] == "Awaiting Teacher Approval"]
    published = [p for p in packages if p["status"] == "Published"]
    total_verified = sum(int(p.get("total_verified") or 0) for p in packages)
    total_req = sum(int(p.get("total_requested") or 0) for p in packages)
    ver_rate = f"{round((total_verified / total_req) * 100)}%" if total_req > 0 else "—"

    c1, c2, c3, c4 = st.columns(4)
    with c1:
        render_metric_card(
            "Accessible Documents",
            len(docs),
            f"{sum(int(d.get('chunk_count') or 0) for d in docs)} RAG chunks",
        )
    with c2:
        render_metric_card("Study Packages", len(packages), f"{len(published)} published to library")
    with c3:
        render_metric_card("Awaiting Approval", len(awaiting), "Mandatory teacher HITL gate")
    with c4:
        render_metric_card("Verification Rate", ver_rate, f"{total_verified}/{total_req} RAG-verified")

    st.markdown("<div style='height:12px'></div>", unsafe_allow_html=True)
    left, right = st.columns([2, 1], gap="large")

    with left:
        st.subheader("Study Packages")
        b1, b2, _ = st.columns([1.2, 1.5, 1.3])
        with b1:
            if st.button("Upload Material", use_container_width=True, key="dash_up"):
                navigate_to("upload")
        with b2:
            if st.button("Generate Notes & Quiz", type="primary", use_container_width=True, key="dash_gen"):
                navigate_to("quiz_generator")

        if not packages:
            st.info("No study packages generated yet. Upload a document or load the sample course first.")
        else:
            rows = []
            for p in packages:
                rows.append(
                    {
                        "Package": p["title"],
                        "Source Document": p["document_title"],
                        "Status": p["status"],
                        "Verified": f"{p.get('total_verified') or 0}/{p.get('total_requested') or 0}",
                        "A2A Calls": int(p.get("a2a_count") or 0),
                        "Created": format_datetime(p.get("created_at")),
                    }
                )
            st.dataframe(pd.DataFrame(rows), use_container_width=True, hide_index=True)

            pkg_map = {p["id"]: f"{p['title']} ({p['status']})" for p in packages}
            sel_id = st.selectbox(
                "Quick Open Package",
                options=list(pkg_map.keys()),
                format_func=lambda x: pkg_map[x],
                key="dash_quick_pkg",
            )
            a1, a2, a3, a4 = st.columns(4)
            with a1:
                if st.button("Study Notes", use_container_width=True, key="dash_notes"):
                    navigate_to("study_notes", package_id=sel_id)
            with a2:
                if st.button("Take Quiz", use_container_width=True, key="dash_take"):
                    navigate_to("take_quiz", package_id=sel_id)
            with a3:
                if user["role"] == "teacher" and st.button("Accuracy Report", use_container_width=True, key="dash_acc"):
                    navigate_to("accuracy_report", package_id=sel_id)
            with a4:
                if user["role"] == "teacher" and st.button("Approve", type="primary", use_container_width=True, key="dash_app"):
                    navigate_to("teacher_approval", package_id=sel_id)

    with right:
        st.subheader("Platform Services")
        a2a = probe_a2a_status()
        n8n_url = get_n8n_webhook_url()
        chroma_url = get_chroma_url()

        st.markdown(
            f"""
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>Gemini AI Provider</strong>
                {status_badge("Online" if is_gemini_configured() else "Offline")}
              </div>
              <div class="sf-mono" style="font-size:0.75rem;color:#94A3B8;margin-top:6px;">
                Model: {get_active_gemini_model()}<br/>
                Embeddings: {get_active_embedding_model()}
              </div>
            </div>
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>A2A SME Specialist</strong>
                {status_badge("Online" if a2a["online"] else "Offline")}
              </div>
              <div class="sf-mono" style="font-size:0.75rem;color:#94A3B8;margin-top:6px;">
                Mode: {a2a["mode"]}<br/>
                Latency: {a2a.get("latencyMs", 0)}ms
              </div>
            </div>
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>n8n Webhook</strong>
                {status_badge("Online" if n8n_url else "Warning")}
              </div>
              <div class="sf-mono" style="font-size:0.75rem;color:#94A3B8;margin-top:6px;">
                {"External webhook configured" if n8n_url else "Not configured (Python orchestrator active)"}
              </div>
            </div>
            <div class="sf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>Storage &amp; Vector DB</strong>
                {status_badge("Online")}
              </div>
              <div class="sf-mono" style="font-size:0.75rem;color:#94A3B8;margin-top:6px;">
                DB: {"PostgreSQL" if is_postgres() else "SQLite (WAL)"}<br/>
                ChromaDB: {"Configured" if chroma_url else "Optional (SQLite/DB cosine active)"}
              </div>
            </div>
            """,
            unsafe_allow_html=True,
        )
