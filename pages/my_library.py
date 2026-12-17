"""My Library — Published & Teacher-Approved Study Packages."""

from __future__ import annotations

from typing import Any
import streamlit as st

from pages import navigate_to
from services.database_service import list_published_library
from utils.helpers import format_datetime
from utils.ui import render_page_header


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Approved Course Catalog",
        "My Library",
        "Browse study notes and assessments verified by Accuracy Reviewer and explicitly published by faculty.",
    )

    items = list_published_library()
    query = st.text_input("Filter library by title or subject", placeholder="e.g., OSPF, Neural Networks...")
    if query.strip():
        q = query.strip().lower()
        items = [
            it
            for it in items
            if q in it["title"].lower()
            or q in it["subject_area"].lower()
            or q in it["document_title"].lower()
        ]

    if not items:
        st.info(
            "No published study packages match your filter yet. Once a teacher approves and publishes a "
            "study package in **Teacher Approval**, it appears here."
        )
        return

    cols = st.columns(3, gap="medium")
    for idx, item in enumerate(items):
        with cols[idx % 3]:
            with st.container(border=True):
                st.caption(f"{item['subject_area']} · Approved by {item['approved_by_name']}")
                st.markdown(f"#### {item['title']}")
                st.caption(f"Source: {item['document_title']} ({item['page_count']} pages)")
                m1, m2 = st.columns(2)
                m1.metric("Verified Items", item["verified_question_count"])
                avg = f"{item['avg_score']}% ({item['attempt_count']})" if item["avg_score"] is not None else "No attempts"
                m2.metric("Avg Score", avg)
                st.caption(f"Published {format_datetime(item['published_at'])}")
                b1, b2 = st.columns(2)
                with b1:
                    if st.button("Read Notes", key=f"lib_notes_{item['id']}", use_container_width=True):
                        navigate_to("study_notes", package_id=item["package_id"])
                with b2:
                    if st.button("Take Quiz", type="primary", key=f"lib_quiz_{item['id']}", use_container_width=True):
                        navigate_to("take_quiz", package_id=item["package_id"])
