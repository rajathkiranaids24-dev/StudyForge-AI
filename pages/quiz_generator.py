"""Quiz Generator & Multi-Agent Pipeline Trigger page."""

from __future__ import annotations

from typing import Any
import streamlit as st

from pages import navigate_to
from services.database_service import get_document_topics, list_documents_for_user
from services.workflow_service import run_full_generation_pipeline
from utils.config import is_gemini_configured
from utils.ui import render_page_header


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Multi-Agent Pipeline",
        "Notes & Quiz Generator",
        "Configure source documents, topics, difficulty, question formats, and A2A specialist verification to run all 3 agents.",
    )

    docs = list_documents_for_user(user)
    if not docs:
        st.info("Upload and index at least one course document before starting generation.")
        if st.button("Go to Upload Study Materials", type="primary"):
            navigate_to("upload")
        return

    doc_map = {d["id"]: f"{d['title']} ({d['page_count']} pages · {d['chunk_count']} chunks · {d['status']})" for d in docs}
    doc_ids = list(doc_map.keys())
    pref_doc = st.session_state.get("selected_doc_id")
    default_idx = doc_ids.index(pref_doc) if pref_doc in doc_ids else 0

    primary_doc_id = st.selectbox(
        "Primary Course Material (RAG Indexed)",
        options=doc_ids,
        index=default_idx,
        format_func=lambda x: doc_map[x],
    )
    primary_doc = next(d for d in docs if d["id"] == primary_doc_id)
    topics_rows = get_document_topics(primary_doc_id)

    other_ids = [d["id"] for d in docs if d["id"] != primary_doc_id]
    extra_ids = []
    if other_ids:
        extra_ids = st.multiselect(
            "Include Additional Documents in RAG Context (Optional)",
            options=other_ids,
            format_func=lambda x: doc_map[x],
        )

    with st.form("quiz_gen_form"):
        c1, c2 = st.columns(2)
        with c1:
            pkg_title = st.text_input("Study Package Title", value=f"{primary_doc['title']} — Study Package")
        with c2:
            subj = st.text_input("Subject Area", value=primary_doc.get("subject_area") or "Computer Science")

        selected_sections = st.multiselect(
            "Select Detected Chapters / Sections (optional)",
            options=[t["section_title"] for t in topics_rows],
        )
        custom_topics = st.text_input(
            "Or Enter Specific Focus Topics (comma-separated)",
            placeholder="e.g., OSPF, Link-State Routing, Area 0",
        )

        g1, g2, g3 = st.columns(3)
        with g1:
            difficulty = st.selectbox("Difficulty", ["Mixed", "Easy", "Medium", "Hard"])
        with g2:
            q_count = st.select_slider("Number of Questions", options=[3, 5, 8, 10, 12, 15, 20], value=10)
        with g3:
            max_retries = st.slider("Accuracy Reviewer Revision Limit", 1, 3, 2)

        q_types = st.multiselect(
            "Question Types",
            options=["mcq", "true_false", "fill_blank", "short_answer"],
            default=["mcq", "true_false", "fill_blank", "short_answer"],
            format_func=lambda x: {
                "mcq": "Multiple Choice (MCQ)",
                "true_false": "True / False",
                "fill_blank": "Fill in the Blanks",
                "short_answer": "Short Answer",
            }[x],
        )

        enable_a2a = st.checkbox("Enable A2A Subject Matter Expert Verification", value=True)
        run_btn = st.form_submit_button("Start Multi-Agent Generation", type="primary", use_container_width=True)

    if run_btn:
        if not is_gemini_configured():
            st.error("GEMINI_API_KEY is not configured. Add it in `.streamlit/secrets.toml`, `.env`, or **Settings**.")
            return
        if primary_doc["chunk_count"] == 0:
            st.error("Selected document has 0 chunks. Upload or re-index the document first.")
            return
        if not q_types:
            st.error("Select at least one question type.")
            return

        focus = list(dict.fromkeys(selected_sections + [t.strip() for t in custom_topics.split(",") if t.strip()]))
        progress_bar = st.progress(0, text="Initializing multi-agent workflow...")

        def on_step(pct: int, msg: str) -> None:
            progress_bar.progress(min(100, pct), text=msg)

        try:
            pkg_id = run_full_generation_pipeline(
                user_id=user["id"],
                document_id=primary_doc_id,
                document_ids=[primary_doc_id] + extra_ids,
                title=pkg_title.strip() or f"{primary_doc['title']} — Study Package",
                subject_area=subj.strip() or "General",
                focus_topics=focus,
                difficulty=difficulty,
                question_count=int(q_count),
                question_types=q_types,
                max_retries=int(max_retries),
                enable_a2a=enable_a2a,
                on_step=on_step,
            )
            st.session_state["selected_package_id"] = pkg_id
            st.success("Multi-agent study package generated and queued for Teacher Review!")
            b1, b2, b3 = st.columns(3)
            with b1:
                if st.button("View Study Notes", use_container_width=True):
                    navigate_to("study_notes", package_id=pkg_id)
            with b2:
                if user["role"] == "teacher" and st.button("View Accuracy Report", use_container_width=True):
                    navigate_to("accuracy_report", package_id=pkg_id)
            with b3:
                if user["role"] == "teacher" and st.button("Open Teacher Approval", type="primary", use_container_width=True):
                    navigate_to("teacher_approval", package_id=pkg_id)
        except Exception as exc:
            progress_bar.empty()
            st.error(f"Generation failed: {exc}")
