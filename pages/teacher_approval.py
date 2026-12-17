"""Teacher Review & Approval Management page."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any
import streamlit as st
from sqlalchemy import text

from agents.accuracy_reviewer import run_accuracy_review_and_revision_loop
from agents.quiz_creator import revise_question_with_feedback
from pages import navigate_to, render_package_selector
from services.database_service import (
    get_engine,
    get_package_detail,
    invalidate_approval_if_needed,
    record_teacher_approval,
    update_notes_overview,
    update_package_state,
    update_question_manual,
)
from services.rag_service import retrieve_relevant_chunks
from utils.config import is_gemini_configured
from utils.helpers import format_datetime
from utils.ui import render_page_header, status_badge


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Human-in-the-Loop Governance",
        "Teacher Approval Workbench",
        "Review generated study notes and verified quiz questions, edit content, approve, publish, request revisions, or reject.",
    )

    if user["role"] != "teacher":
        st.warning("Teacher approval controls are restricted to Faculty / Teacher accounts.")
        return

    pkg_id = render_package_selector(user, "approval")
    if not pkg_id:
        st.info("No study packages awaiting review.")
        return

    detail = get_package_detail(pkg_id)
    if not detail:
        st.error("Study package not found.")
        return

    pkg = detail["package"]
    questions = detail["questions"]
    verified_cnt = sum(1 for q in questions if q["verificationStatus"] == "Verified" and not q["excludedFromApproved"])
    flagged_cnt = len(questions) - verified_cnt

    st.markdown(
        f"""
        <div class="sf-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <div>
              <div class="sf-mono" style="font-size:0.74rem;color:#60A5FA;">MANDATORY APPROVAL GATE</div>
              <h3 style="margin:4px 0;">{pkg['title']}</h3>
              <div style="font-size:0.82rem;color:#94A3B8;">
                Source: {pkg['document_title']} · {verified_cnt} verified included · {flagged_cnt} flagged/excluded
              </div>
            </div>
            <div>{status_badge(pkg['status'])}</div>
          </div>
        </div>
        """,
        unsafe_allow_html=True,
    )

    comments = st.text_input(
        "Reviewer Comments / Revision Feedback (logged with your Teacher ID)",
        placeholder="e.g., Verified against Chapter 1-3 OSPF lecture slides.",
        key=f"app_comments_{pkg_id}",
    )

    b1, b2, b3, b4 = st.columns(4)
    with b1:
        if st.button("Approve Package", type="primary", use_container_width=True, disabled=pkg["status"] in ("Processing", "Under AI Review")):
            try:
                record_teacher_approval(pkg_id, user["id"], "Approved", comments)
                st.success("Study package Approved. You may now Publish to My Library.")
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
    with b2:
        if st.button("Publish to Library", use_container_width=True, disabled=pkg["status"] != "Approved"):
            try:
                record_teacher_approval(pkg_id, user["id"], "Published", comments)
                st.success("Published to My Library!")
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
    with b3:
        if st.button("Request AI Revision", use_container_width=True):
            if not is_gemini_configured():
                st.error("GEMINI_API_KEY is required for AI revision.")
            else:
                try:
                    record_teacher_approval(pkg_id, user["id"], "Revision Requested", comments)
                    if detail.get("quiz"):
                        with st.spinner("Running Accuracy Reviewer revision loop..."):
                            run_accuracy_review_and_revision_loop(
                                package_id=pkg_id,
                                document_id=pkg["document_id"],
                                subject_area=pkg["subject_area"],
                                quiz_id=detail["quiz"]["id"],
                                max_retries=1,
                                enable_a2a=True,
                            )
                            update_package_state(
                                pkg_id,
                                status="Awaiting Teacher Approval",
                                current_stage="Revision Complete — Ready for Re-Approval",
                            )
                    st.success("AI revision completed and re-queued for approval.")
                    st.rerun()
                except Exception as exc:
                    st.error(str(exc))
    with b4:
        if st.button("Reject Package", use_container_width=True):
            try:
                record_teacher_approval(pkg_id, user["id"], "Rejected", comments)
                st.warning("Study package Rejected.")
                st.rerun()
            except Exception as exc:
                st.error(str(exc))

    st.caption("Governance Rule: Only verified questions proceed to approval/publication. Editing approved content automatically invalidates prior approval.")

    # 1. Notes Review & Inline Edit
    if detail.get("notes"):
        notes = detail["notes"]
        with st.expander(f"1. Generated Study Notes (v{notes['version']}) — Inspect & Edit Overview", expanded=True):
            new_ov = st.text_area("Overview / Topic Introduction", value=notes["overview"], height=120, key=f"edit_ov_{pkg_id}")
            if st.button("Save Notes Overview", key=f"save_ov_{pkg_id}"):
                inv = update_notes_overview(pkg_id, user["id"], new_ov)
                st.success(
                    "Notes updated." + (" Previous teacher approval invalidated — re-approval required." if inv else "")
                )
                st.rerun()

    # 2. Questions Review, Inline Edit & Single-Question AI Revision
    st.subheader(f"2. Quiz Questions ({len(questions)})")
    if st.button("Inspect Full RAG Evidence Report"):
        navigate_to("accuracy_report", package_id=pkg_id)

    for q in questions:
        with st.expander(
            f"Q{q['questionIndex']} · {q['verificationStatus']} ({round(q['confidenceScore'])}%) — {q['questionText'][:85]}"
        ):
            st.markdown(status_badge(q["verificationStatus"]), unsafe_allow_html=True)
            with st.form(f"edit_q_form_{q['id']}"):
                qt = st.text_area("Question Text", value=q["questionText"], height=80)
                c1, c2 = st.columns(2)
                with c1:
                    ans = st.text_input("Correct Answer", value=q["correctAnswer"])
                with c2:
                    diff_opts = ["Easy", "Medium", "Hard"]
                    diff = st.selectbox("Difficulty", diff_opts, index=diff_opts.index(q["difficulty"]) if q["difficulty"] in diff_opts else 1)
                exp = st.text_area("Explanation", value=q["explanation"], height=80)
                excl = st.checkbox("Exclude from Published Quiz", value=q["excludedFromApproved"])
                save_q = st.form_submit_button("Save Question Edits")

            if save_q:
                try:
                    inv = update_question_manual(
                        package_id=pkg_id,
                        question_id=q["id"],
                        teacher_id=user["id"],
                        question_text=qt,
                        correct_answer=ans,
                        explanation=exp,
                        difficulty=diff,
                        excluded=excl,
                    )
                    st.success("Question saved." + (" Approval invalidated — re-approve required." if inv else ""))
                    st.rerun()
                except Exception as exc:
                    st.error(str(exc))

            if st.button(f"AI Revise Q{q['questionIndex']} using RAG", key=f"ai_rev_{q['id']}"):
                if not is_gemini_configured():
                    st.error("GEMINI_API_KEY is required.")
                else:
                    with st.spinner("Retrieving evidence & revising question..."):
                        try:
                            ev = retrieve_relevant_chunks([pkg["document_id"]], f"{q['topic']}: {q['questionText']} {comments}", top_k=4)
                            others = [item["questionText"] for item in questions if item["id"] != q["id"]]
                            rev = revise_question_with_feedback(
                                original_question=q,
                                reviewer_feedback=f"Teacher Revision Request: {comments or 'Clarify and anchor to source.'}",
                                evidence_chunks=ev,
                                existing_question_texts=others,
                            )
                            now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                            eng = get_engine()
                            with eng.begin() as conn:
                                conn.execute(
                                    text(
                                        """INSERT INTO revision_history
                                           (id, package_id, question_id, iteration, previous_question,
                                            previous_answer, reviewer_feedback, revised_question,
                                            revised_answer, outcome_status, created_at)
                                           VALUES (:id, :pid, :qid, :iter, :pq, :pa, :fb, :rq, :ra,
                                                   'Teacher-Requested Revision', :now)"""
                                    ),
                                    {
                                        "id": str(uuid.uuid4()),
                                        "pid": pkg_id,
                                        "qid": q["id"],
                                        "iter": q["revisionCount"] + 1,
                                        "pq": q["questionText"],
                                        "pa": q["correctAnswer"],
                                        "fb": comments or "Teacher revision request",
                                        "rq": rev["questionText"],
                                        "ra": rev["correctAnswer"],
                                        "now": now,
                                    },
                                )
                                conn.execute(
                                    text(
                                        """UPDATE quiz_questions
                                           SET question_text = :qt, options_json = :opts, correct_answer = :ans,
                                               verification_status = 'Verified', confidence_score = 88,
                                               revision_count = revision_count + 1, excluded_from_approved = 0, updated_at = :now
                                           WHERE id = :qid"""
                                    ),
                                    {
                                        "qt": rev["questionText"],
                                        "opts": json.dumps(rev.get("options", [])),
                                        "ans": rev["correctAnswer"],
                                        "now": now,
                                        "qid": q["id"],
                                    },
                                )
                                conn.execute(
                                    text(
                                        """UPDATE answer_explanations
                                           SET explanation_text = :exp, supporting_quote = :sq,
                                               page_numbers_json = :pg, updated_at = :now
                                           WHERE question_id = :qid"""
                                    ),
                                    {
                                        "exp": rev.get("explanation", ""),
                                        "sq": rev.get("supportingQuote", ""),
                                        "pg": json.dumps(rev.get("pageNumbers", [1])),
                                        "now": now,
                                        "qid": q["id"],
                                    },
                                )
                            invalidate_approval_if_needed(
                                pkg_id, user["id"], f"Question #{q['questionIndex']} regenerated via AI Revise."
                            )
                            st.success(f"Q{q['questionIndex']} revised.")
                            st.rerun()
                        except Exception as exc:
                            st.error(str(exc))

    # 3. Immutable Approval Audit Trail
    st.subheader("3. Teacher Approval & Governance Audit Trail")
    approvals = detail["approvals"]
    if not approvals:
        st.info("No teacher approval recorded yet. Unapproved content cannot be published.")
    else:
        for ap in approvals:
            st.markdown(
                f"{status_badge(ap['action'])} · **{ap['teacher_name']}** — {ap.get('comments', '')} "
                f"*(Recorded {format_datetime(ap['created_at'])})*",
                unsafe_allow_html=True,
            )
