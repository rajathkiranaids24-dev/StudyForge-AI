"""Interactive One-Question-at-a-Time Quiz Taking & Results page."""

from __future__ import annotations

from typing import Any
import streamlit as st

from pages import navigate_to, render_package_selector
from services.database_service import get_package_detail, record_quiz_attempt
from utils.ui import render_page_header

TYPE_LABELS = {
    "mcq": "Multiple Choice",
    "true_false": "True / False",
    "fill_blank": "Fill in the Blank",
    "short_answer": "Short Answer",
}


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Assessment Workspace",
        "Take Quiz & View Results",
        "Attempt verified questions one at a time. Answers and explanations remain hidden until you submit.",
    )

    pkg_id = render_package_selector(user, "take")
    if not pkg_id:
        st.info("No study packages available. Open Published Library or generate a study package.")
        if st.button("Browse Published Library", type="primary"):
            navigate_to("my_library")
        return

    detail = get_package_detail(pkg_id, mask_answers_for_take=True)
    if not detail:
        st.error("Study package not found.")
        return

    questions = detail["questions"]
    if not questions:
        st.warning("This package has 0 verified questions available for quiz taking.")
        return

    state_key = f"quiz_state_{pkg_id}"
    if state_key not in st.session_state:
        st.session_state[state_key] = {
            "started": False,
            "idx": 0,
            "answers": {},
            "result": None,
        }
    qstate = st.session_state[state_key]

    # 1. RESULTS SCREEN
    if qstate["result"] is not None:
        res = qstate["result"]
        st.markdown(
            f"""
            <div class="sf-card" style="border-color:#2563EB;">
              <div class="sf-mono" style="color:#60A5FA;font-size:0.75rem;">QUIZ ATTEMPT RECORDED</div>
              <h3 style="margin:6px 0 4px 0;">Score: {res['scorePercent']}% ({res['correctAnswers']}/{res['totalQuestions']} correct)</h3>
              <div style="color:#94A3B8;font-size:0.85rem;">Performance logged to Analytics. Review answers and source citations below.</div>
            </div>
            """,
            unsafe_allow_html=True,
        )

        r1, r2, _ = st.columns([1, 1, 2])
        with r1:
            if st.button("Retake Quiz", type="primary", use_container_width=True):
                st.session_state[state_key] = {"started": True, "idx": 0, "answers": {}, "result": None}
                st.rerun()
        with r2:
            if st.button("Review Study Notes", use_container_width=True):
                navigate_to("study_notes", package_id=pkg_id)

        for idx, item in enumerate(res["evaluated"], start=1):
            with st.container(border=True):
                badge = "🟢 Correct" if item["isCorrect"] else "🔴 Incorrect"
                st.markdown(
                    f"**Question {idx}** · {TYPE_LABELS.get(item['questionType'], item['questionType'])} · "
                    f"{item['difficulty']} · `{item['topic']}` — **{badge}**"
                )
                st.markdown(f"##### {item['questionText']}")
                c1, c2 = st.columns(2)
                with c1:
                    st.caption("Your Answer")
                    st.write(item["userAnswer"] or "*No answer provided*")
                with c2:
                    st.caption("Correct Answer")
                    st.success(item["correctAnswer"])
                st.write(f"**Explanation:** {item['explanation']}")
                st.caption(
                    f"Source: {detail['package']['document_title']} · Pages {', '.join(map(str, item['pageNumbers']))}"
                    + (f" · \"{item['supportingQuote']}\"" if item.get("supportingQuote") else "")
                )
        return

    # 2. START SCREEN
    if not qstate["started"]:
        with st.container(border=True):
            st.subheader(detail["quiz"]["title"] if detail.get("quiz") else detail["package"]["title"])
            st.write(f"**Source Material:** {detail['package']['document_title']}")
            m1, m2, m3 = st.columns(3)
            m1.metric("Verified Questions", len(questions))
            m2.metric("Difficulty", detail["quiz"]["difficulty"] if detail.get("quiz") else "Mixed")
            m3.metric("Grading", "Instant Review")
            st.caption("Correct answers and explanations remain hidden until quiz submission.")
            if st.button("Start Quiz", type="primary"):
                qstate["started"] = True
                st.rerun()
        return

    # 3. ACTIVE ONE-QUESTION-AT-A-TIME QUIZ INTERFACE
    idx = max(0, min(len(questions) - 1, qstate["idx"]))
    q = questions[idx]
    answered_cnt = sum(1 for item in questions if str(qstate["answers"].get(item["id"], "")).strip())
    st.progress((idx + 1) / len(questions), text=f"Question {idx + 1} of {len(questions)} · Answered {answered_cnt}/{len(questions)}")

    # Question Jump Strip
    jump_cols = st.columns(min(10, len(questions)))
    for i, item in enumerate(questions):
        col = jump_cols[i % len(jump_cols)]
        label = f"[{i + 1}]" if i == idx else (f"{i + 1}✓" if str(qstate["answers"].get(item["id"], "")).strip() else f"{i + 1}")
        if col.button(label, key=f"jump_{pkg_id}_{i}", use_container_width=True):
            qstate["idx"] = i
            st.rerun()

    with st.container(border=True):
        st.caption(f"Q{idx + 1} · {TYPE_LABELS.get(q['questionType'], q['questionType'])} · {q['difficulty']} · Topic: {q['topic']}")
        st.markdown(f"#### {q['questionText']}")

        prev_val = qstate["answers"].get(q["id"], "")
        if q.get("options"):
            opts = q["options"]
            radio_idx = opts.index(prev_val) if prev_val in opts else None
            selected = st.radio(
                "Select your answer:",
                options=opts,
                index=radio_idx,
                key=f"q_radio_{pkg_id}_{q['id']}",
            )
            if selected is not None:
                qstate["answers"][q["id"]] = selected
        elif q["questionType"] == "short_answer":
            typed = st.text_area(
                "Your answer:",
                value=prev_val,
                height=120,
                placeholder="Write a concise answer grounded in the course material...",
                key=f"q_text_{pkg_id}_{q['id']}",
            )
            qstate["answers"][q["id"]] = typed
        else:
            typed = st.text_input(
                "Fill in the missing term:",
                value=prev_val,
                key=f"q_fill_{pkg_id}_{q['id']}",
            )
            qstate["answers"][q["id"]] = typed

        nav1, _, nav2 = st.columns([1, 2, 1])
        with nav1:
            if st.button("← Previous", disabled=(idx == 0), use_container_width=True):
                qstate["idx"] = max(0, idx - 1)
                st.rerun()
        with nav2:
            if idx < len(questions) - 1:
                if st.button("Next →", type="primary", use_container_width=True):
                    qstate["idx"] = min(len(questions) - 1, idx + 1)
                    st.rerun()
            else:
                if st.button("Submit Quiz", type="primary", use_container_width=True):
                    try:
                        qstate["result"] = record_quiz_attempt(pkg_id, user["id"], qstate["answers"])
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))
