"""Teacher Quiz Preview & Answer Key Inspector page."""

from __future__ import annotations

from typing import Any
import streamlit as st

from pages import navigate_to, render_package_selector
from services.database_service import get_package_detail
from utils.ui import render_page_header, status_badge

TYPE_LABELS = {
    "mcq": "Multiple Choice",
    "true_false": "True / False",
    "fill_blank": "Fill in the Blank",
    "short_answer": "Short Answer",
}


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Faculty Inspection",
        "Quiz Preview & Answer Key",
        "Inspect all generated questions, answer keys, explanations, verification status, and page citations.",
    )

    if user["role"] != "teacher":
        st.warning("Quiz Answer Key preview is restricted to teachers. Use **Take Quiz** to attempt quizzes.")
        if st.button("Go to Take Quiz", type="primary"):
            navigate_to("take_quiz")
        return

    pkg_id = render_package_selector(user, "preview")
    if not pkg_id:
        st.info("No study packages available.")
        return

    detail = get_package_detail(pkg_id, mask_answers_for_take=False)
    if not detail or not detail.get("questions"):
        st.info("No quiz questions generated for this package yet.")
        return

    f1, f2, f3 = st.columns(3)
    with f1:
        diff_filter = st.selectbox("Filter Difficulty", ["All", "Easy", "Medium", "Hard"])
    with f2:
        status_filter = st.selectbox("Filter Verification", ["All", "Verified", "Flagged / Excluded"])
    with f3:
        reveal = st.toggle("Show Answers & Explanations", value=True)

    questions = detail["questions"]
    filtered = [
        q
        for q in questions
        if (diff_filter == "All" or q["difficulty"] == diff_filter)
        and (
            status_filter == "All"
            or (status_filter == "Verified" and q["verificationStatus"] == "Verified")
            or (status_filter == "Flagged / Excluded" and q["verificationStatus"] != "Verified")
        )
    ]

    st.caption(f"Showing {len(filtered)} of {len(questions)} questions")

    for q in filtered:
        with st.container(border=True):
            st.markdown(
                f"**Q{q['questionIndex']}** · {TYPE_LABELS.get(q['questionType'], q['questionType'])} · "
                f"{q['difficulty']} · `{q['topic']}` &nbsp; {status_badge(q['verificationStatus'])} "
                f"*(Confidence: {round(q['confidenceScore'])}%)*",
                unsafe_allow_html=True,
            )
            st.markdown(f"##### {q['questionText']}")
            if q.get("options"):
                for opt in q["options"]:
                    is_ans = opt.strip().lower() == q["correctAnswer"].strip().lower()
                    prefix = "✅ " if (reveal and is_ans) else "• "
                    st.markdown(f"{prefix}{opt}")
            if reveal:
                st.success(f"**Correct Answer:** {q['correctAnswer']}")
                st.write(f"**Explanation:** {q['explanation']}")
                st.caption(
                    f"Source Pages: {', '.join(map(str, q.get('pageNumbers', [1])))} · "
                    f"Quote: \"{q.get('supportingQuote', '')}\""
                )
