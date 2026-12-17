"""Accuracy Reviewer Report & A2A Verification Dashboard page."""

from __future__ import annotations

from typing import Any
import streamlit as st

from agents.accuracy_reviewer import review_study_notes_accuracy, run_accuracy_review_and_revision_loop
from pages import navigate_to, render_package_selector
from services.a2a_service import probe_a2a_status
from services.database_service import get_package_detail, update_package_state
from utils.config import is_gemini_configured
from utils.helpers import format_datetime
from utils.ui import render_metric_card, render_page_header, status_badge


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Agent 3 · Accuracy Reviewer + A2A SME",
        "Accuracy & Evidence Audit Report",
        "Inspect independent RAG verification verdicts, revision loop diffs, excluded questions, and A2A specialist interactions.",
    )

    if user["role"] != "teacher":
        st.warning("Accuracy Reviewer audit reports are restricted to teachers.")
        return

    pkg_id = render_package_selector(user, "accuracy")
    if not pkg_id:
        st.info("No study packages available.")
        return

    detail = get_package_detail(pkg_id)
    if not detail:
        st.error("Study package not found.")
        return

    pkg = detail["package"]
    questions = detail["questions"]
    reviews = detail["reviews"]
    revisions = detail["revisions"]
    a2a_calls = detail["a2aInteractions"]

    if st.button("Re-run Accuracy Review & A2A Check", type="primary"):
        if not is_gemini_configured():
            st.error("GEMINI_API_KEY is required to run Accuracy Reviewer.")
        elif not detail.get("notes") or not detail.get("quiz"):
            st.error("Both study notes and quiz must exist before Accuracy Reviewer runs.")
        else:
            with st.spinner("Running RAG evidence verification & A2A specialist loop..."):
                try:
                    review_study_notes_accuracy(
                        package_id=pkg_id,
                        document_id=pkg["document_id"],
                        notes=detail["notes"],
                    )
                    summary = run_accuracy_review_and_revision_loop(
                        package_id=pkg_id,
                        document_id=pkg["document_id"],
                        subject_area=pkg["subject_area"],
                        quiz_id=detail["quiz"]["id"],
                        max_retries=2,
                        enable_a2a=True,
                    )
                    update_package_state(
                        pkg_id,
                        status="Awaiting Teacher Approval",
                        current_stage="Accuracy Re-Review Complete",
                    )
                    st.success(
                        f"Re-review complete: {summary['verifiedCount']}/{summary['totalQuestions']} verified, "
                        f"{summary['revisedCount']} revised, {summary['unsupportedCount']} excluded."
                    )
                    st.rerun()
                except Exception as exc:
                    st.error(str(exc))

    verified_qs = [q for q in questions if q["verificationStatus"] == "Verified"]
    revised_qs = [q for q in questions if q["revisionCount"] > 0]
    unsupported_qs = [q for q in questions if q["verificationStatus"] == "Unsupported"]
    rejected_qs = [q for q in questions if q["verificationStatus"] == "Rejected"]
    avg_conf = round(sum(q["confidenceScore"] for q in questions) / len(questions)) if questions else 0

    c1, c2, c3, c4, c5 = st.columns(5)
    with c1:
        render_metric_card("Total Reviewed", len(questions), f"Avg confidence {avg_conf}%")
    with c2:
        render_metric_card("VERIFIED", len(verified_qs), "Ready for approval")
    with c3:
        render_metric_card("Revised (Loop)", len(revised_qs), f"{len(revisions)} total diffs")
    with c4:
        render_metric_card("UNSUPPORTED", len(unsupported_qs), "Excluded from quiz")
    with c5:
        render_metric_card("REJECTED", len(rejected_qs), "Excluded from quiz")

    a2a_probe = probe_a2a_status()
    failed_a2a = [a for a in a2a_calls if int(a.get("http_status") or 0) == 0 or int(a.get("http_status") or 0) >= 400]
    if not a2a_probe["online"] or failed_a2a:
        st.warning(
            f"A2A Subject Matter Expert warning: {a2a_probe.get('error') or 'One or more A2A consultations could not reach external service; verified via local RAG evidence.'}"
        )

    notes_rev = next((r for r in reviews if r["review_target"] == "notes"), None)
    if notes_rev:
        st.markdown(
            f"<div class='sf-card'><strong>Study Notes Grounding Audit</strong> &nbsp; {status_badge(notes_rev['status'])} "
            f"({round(notes_rev['confidence_score'])}%)<p style='margin-top:6px;color:#CBD5E1'>{notes_rev['reviewer_feedback']}</p></div>",
            unsafe_allow_html=True,
        )

    tab_q, tab_rev, tab_a2a = st.tabs(
        [
            f"Question Evidence Audit ({len(questions)})",
            f"Revision Loop Diffs ({len(revisions)})",
            f"A2A Specialist Log ({len(a2a_calls)})",
        ]
    )

    with tab_q:
        for q in questions:
            q_revs = [r for r in reviews if r.get("question_id") == q["id"]]
            latest = q_revs[0] if q_revs else None
            with st.container(border=True):
                st.markdown(
                    f"**Q{q['questionIndex']}** · {q['topic']} · {q['difficulty']} &nbsp; "
                    f"{status_badge(q['verificationStatus'])} *(Confidence {round(q['confidenceScore'])}%)*",
                    unsafe_allow_html=True,
                )
                st.write(q["questionText"])
                st.caption(f"Answer: {q['correctAnswer']}")
                if latest:
                    st.write(f"**Reviewer Feedback:** {latest['reviewer_feedback']}")
                    for ev in (latest.get("retrievedEvidence") or [])[:2]:
                        st.info(
                            f"RAG Evidence · Page {ev.get('pageNumber')} · "
                            f"Similarity {float(ev.get('similarity', 0)) * 100:.1f}%\n\n{ev.get('excerpt', '')}"
                        )

    with tab_rev:
        if not revisions:
            st.success("All questions passed initial verification without requiring revision iterations.")
        for rev in revisions:
            with st.container(border=True):
                st.caption(f"Iteration #{rev['iteration']} · {rev['outcome_status']} · {format_datetime(rev['created_at'])}")
                st.warning(f"Reviewer Feedback: {rev['reviewer_feedback']}")
                col1, col2 = st.columns(2)
                with col1:
                    st.markdown("**Before Revision**")
                    st.write(rev["previous_question"])
                    st.caption(f"Answer: {rev['previous_answer']}")
                with col2:
                    st.markdown("**After Revision**")
                    st.write(rev["revised_question"])
                    st.caption(f"Answer: {rev['revised_answer']}")

    with tab_a2a:
        with st.expander("Inspect A2A Agent Card JSON"):
            st.json(a2a_probe.get("card", {}))
        if not a2a_calls:
            st.info("No A2A specialist consultations recorded for this package.")
        for call in a2a_calls:
            with st.container(border=True):
                st.markdown(
                    f"**{call['agent_name']}** · {status_badge(call.get('specialist_verdict') or 'Logged')} · "
                    f"`HTTP {call['http_status']}` · `{call['latency_ms']}ms`",
                    unsafe_allow_html=True,
                )
                data = (
                    call.get("responsePayload", {})
                    .get("result", {})
                    .get("artifacts", [{}])[0]
                    .get("parts", [{}])[0]
                    .get("data", {})
                )
                if data:
                    st.write(f"**Technical Explanation:** {data.get('technicalExplanation', '')}")
                    if data.get("terminologyClarification"):
                        st.caption(f"Terminology: {data['terminologyClarification']}")
                    st.caption(f"Authority Rule: {data.get('courseMaterialAuthorityNote', '')}")

    if st.button("Proceed to Teacher Approval", type="primary"):
        navigate_to("teacher_approval", package_id=pkg_id)
