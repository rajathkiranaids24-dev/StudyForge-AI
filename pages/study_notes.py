"""AI Study Notes Generator & Structured Viewer page."""

from __future__ import annotations

from typing import Any
import pandas as pd
import streamlit as st

from agents.content_analyst import run_content_analyst_agent
from pages import navigate_to, render_package_selector
from services.database_service import (
    get_document_topics,
    get_package_detail,
    invalidate_approval_if_needed,
    save_generated_notes,
)
from utils.config import is_gemini_configured
from utils.ui import render_page_header, status_badge


def _build_markdown(pkg: dict[str, Any], notes: dict[str, Any]) -> str:
    lines = [
        f"# {pkg['title']}",
        f"Source: {pkg['document_title']} | Status: {pkg['status']} | Version: {notes.get('version', 1)}",
        "",
        "## Topic Introduction",
        notes.get("overview", ""),
        "",
        "## Structured Study Notes",
    ]
    for s in notes.get("sections", []):
        lines.append(f"### {s.get('title')} (Pages: {', '.join(map(str, s.get('sourcePages', [])))})")
        if s.get("subtopics"):
            lines.append("Important Points: " + " | ".join(s["subtopics"]))
        lines.append(s.get("summary", ""))
        lines.append("")
        lines.append(s.get("detailedNotes", ""))
        lines.append("")

    if notes.get("definitions"):
        lines.append("## Key Definitions")
        for d in notes["definitions"]:
            lines.append(f"- **{d['term']}** (p.{d['pageNumber']}): {d['definition']}")
        lines.append("")

    if notes.get("keyConcepts"):
        lines.append("## Key Concepts & Formulas")
        for c in notes["keyConcepts"]:
            f_txt = f" | Formula/Rule: `{c['formulaOrRule']}`" if c.get("formulaOrRule") else ""
            lines.append(f"- **{c['name']}** (p.{c['pageNumber']}): {c['explanation']}{f_txt}")
        lines.append("")

    if notes.get("examples"):
        lines.append("## Worked Examples")
        for ex in notes["examples"]:
            lines.append(f"- **{ex['title']}** (p.{ex['pageNumber']}): {ex['example']}")
        lines.append("")

    if notes.get("comparisons"):
        lines.append("## Differences & Comparisons")
        for cmp in notes["comparisons"]:
            lines.append(f"### {cmp['title']}: {cmp['itemA']} vs {cmp['itemB']} (p.{cmp['pageNumber']})")
            for diff in cmp.get("differences", []):
                lines.append(f"- {diff}")
            lines.append("")

    if notes.get("revisionNotes"):
        lines.append("## Short Notes for Revision")
        for r in notes["revisionNotes"]:
            lines.append(f"- {r}")
        lines.append("")

    if notes.get("examTopics"):
        lines.append("## Important Exam Points")
        for e in notes["examTopics"]:
            lines.append(
                f"- **{e['topic']}** [{e['priority']}] (p.{', '.join(map(str, e.get('pageNumbers', [])))}): {e['rationale']}"
            )
        lines.append("")

    lines.extend(["## Final Summary", notes.get("summary") or notes.get("overview", "")])
    return "\n".join(lines)


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Agent 1 · Content Analyst",
        "AI Study Notes",
        "Inspect RAG-grounded structured notes, formulas, examples, comparisons, tables, revision bullets, and page citations.",
    )

    pkg_id = render_package_selector(user, "notes")
    if not pkg_id:
        st.info("No study packages exist yet. Generate one from your uploaded course materials.")
        if st.button("Go to Quiz & Notes Generator", type="primary"):
            navigate_to("quiz_generator")
        return

    detail = get_package_detail(pkg_id)
    if not detail or not detail.get("notes"):
        st.warning("Study notes have not been generated for this package yet.")
        return

    pkg = detail["package"]
    notes = detail["notes"]

    st.markdown(
        f"**Source:** `{pkg['document_title']}` · **Subject:** {pkg['subject_area']} · "
        f"{status_badge(pkg['status'])} · **v{notes.get('version', 1)}**",
        unsafe_allow_html=True,
    )

    md_text = _build_markdown(pkg, notes)
    d_col, _ = st.columns([1, 3])
    with d_col:
        st.download_button(
            "Download Notes (Markdown)",
            data=md_text,
            file_name=f"{pkg['title'].lower().replace(' ', '-')}-notes.md",
            mime="text/markdown",
            use_container_width=True,
        )

    # Topic / Chapter Regenerate Bar
    topics = get_document_topics(pkg["document_id"])
    topic_options = ["All Chapters / Full Document"] + [t["section_title"] for t in topics]
    can_regen = user["role"] == "teacher" or pkg["created_by"] == user["id"]
    if can_regen:
        with st.expander("Select Chapter/Topic & Regenerate Study Notes"):
            with st.form("regen_notes_form"):
                c1, c2 = st.columns(2)
                with c1:
                    chosen_sec = st.selectbox("Detected Chapter / Section", options=topic_options)
                with c2:
                    custom_topic = st.text_input("Or enter custom topic(s)", placeholder="e.g., OSPF, Area 0")
                regen_btn = st.form_submit_button("Regenerate Notes with Content Analyst", type="primary")
            if regen_btn:
                if not is_gemini_configured():
                    st.error("GEMINI_API_KEY is required to regenerate study notes.")
                else:
                    focus = [t.strip() for t in custom_topic.split(",") if t.strip()]
                    if not focus and chosen_sec != "All Chapters / Full Document":
                        focus = [chosen_sec]
                    with st.spinner("Content Analyst is retrieving RAG chunks and regenerating notes..."):
                        try:
                            cfg = pkg.get("config") or {}
                            new_notes = run_content_analyst_agent(
                                document_id=pkg["document_id"],
                                document_ids=cfg.get("documentIds"),
                                document_title=pkg["document_title"],
                                subject_area=pkg["subject_area"],
                                focus_topics=focus,
                            )
                            next_ver = int(notes.get("version") or 1) + 1
                            save_generated_notes(pkg_id, pkg["document_id"], new_notes, version=next_ver)
                            inv = invalidate_approval_if_needed(
                                pkg_id,
                                user["id"],
                                "Study notes were regenerated; re-approval is required before publishing.",
                            )
                            st.success(
                                f"Regenerated study notes (v{next_ver})."
                                + (" Previous approval invalidated." if inv else "")
                            )
                            st.rerun()
                        except Exception as exc:
                            st.error(str(exc))

    st.markdown(f"<div class='sf-card'><strong>Topic Introduction</strong><p style='margin-top:6px'>{notes.get('overview','')}</p></div>", unsafe_allow_html=True)
    if notes.get("verificationNotes"):
        st.caption(f"Accuracy Reviewer Audit: {notes['verificationNotes']}")

    t1, t2, t3, t4, t5, t6, t7 = st.tabs(
        [
            f"Notes & Chapters ({len(notes['sections'])})",
            f"Definitions ({len(notes['definitions'])})",
            f"Concepts & Formulas ({len(notes['keyConcepts'])})",
            f"Examples & Tables ({len(notes.get('examples', [])) + len(notes.get('tables', []))})",
            f"Comparisons ({len(notes.get('comparisons', []))})",
            f"Exam & Revision ({len(notes['examTopics'])})",
            f"Citations ({len(notes['sourceReferences'])})",
        ]
    )

    with t1:
        for i, sec in enumerate(notes.get("sections", []), start=1):
            with st.container(border=True):
                st.markdown(f"#### {i:02d}. {sec['title']} *(Pages {', '.join(map(str, sec.get('sourcePages', [])))})*")
                if sec.get("subtopics"):
                    st.caption("Important Points: " + " · ".join(sec["subtopics"]))
                st.markdown(f"**Summary:** {sec.get('summary', '')}")
                st.write(sec.get("detailedNotes", ""))
        if notes.get("chapterSummaries"):
            st.subheader("Chapter-Wise Summaries")
            for ch in notes["chapterSummaries"]:
                st.markdown(f"- **{ch['chapter']}** *(p.{', '.join(map(str, ch.get('pageNumbers', [])))})*: {ch['summary']}")
        if notes.get("summary"):
            st.info(f"**Final Summary:** {notes['summary']}")

    with t2:
        for d in notes.get("definitions", []):
            st.markdown(f"**{d['term']}** *(Page {d['pageNumber']})*")
            st.write(d["definition"])
            st.divider()

    with t3:
        for c in notes.get("keyConcepts", []):
            with st.container(border=True):
                st.markdown(f"**{c['name']}** *(Page {c['pageNumber']})*")
                st.write(c["explanation"])
                if c.get("formulaOrRule"):
                    st.code(c["formulaOrRule"])

    with t4:
        for ex in notes.get("examples", []):
            with st.container(border=True):
                st.markdown(f"**Example: {ex['title']}** *(Page {ex['pageNumber']})*")
                st.write(ex["example"])
        for tbl in notes.get("tables", []):
            st.markdown(f"**Table: {tbl['title']}** *(Page {tbl['pageNumber']})*")
            df = pd.DataFrame(tbl.get("rows", []), columns=tbl.get("headers", None))
            st.dataframe(df, use_container_width=True, hide_index=True)
        if not notes.get("examples") and not notes.get("tables"):
            st.info("No explicit worked examples or tables extracted from this document.")

    with t5:
        if not notes.get("comparisons"):
            st.info("No direct comparisons identified in the retrieved passages.")
        for cmp in notes.get("comparisons", []):
            with st.container(border=True):
                st.markdown(f"**{cmp['title']}: {cmp['itemA']} vs. {cmp['itemB']}** *(Page {cmp['pageNumber']})*")
                for diff in cmp.get("differences", []):
                    st.markdown(f"- {diff}")

    with t6:
        if notes.get("revisionNotes"):
            st.subheader("Short Revision Notes")
            for bullet in notes["revisionNotes"]:
                st.markdown(f"- {bullet}")
        st.subheader("Important Exam Topics")
        for e in notes.get("examTopics", []):
            st.markdown(
                f"- **[{e['priority']} Priority] {e['topic']}** *(Pages {', '.join(map(str, e.get('pageNumbers', [])))})*: {e['rationale']}"
            )

    with t7:
        for ref in notes.get("sourceReferences", []):
            st.markdown(f"**Document:** `{ref['documentId']}` · **Page {ref['pageNumber']}**")
            st.caption(f'"{ref["excerpt"]}"')
            st.divider()
