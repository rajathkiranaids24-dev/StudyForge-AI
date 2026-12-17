"""Analytics & Reporting Dashboard with interactive Plotly charts."""

from __future__ import annotations

from typing import Any
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

from services.database_service import get_analytics_summary
from utils.helpers import format_datetime
from utils.ui import render_metric_card, render_page_header


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Platform Telemetry",
        "Analytics & Performance Reporting",
        "Live database metrics across document indexing, study notes, quiz accuracy reviews, teacher approvals, and student scores.",
    )

    data = get_analytics_summary(user)
    t = data["totals"]
    acc_rate = f"{round((t['verifiedQuestions'] / t['questions']) * 100)}%" if t["questions"] > 0 else "—"

    c1, c2, c3, c4 = st.columns(4)
    with c1:
        render_metric_card("Uploaded Documents", t["documents"], f"{t['chunks']} indexed RAG chunks")
    with c2:
        render_metric_card("Notes & Quizzes", f"{t['notes']} / {t['quizzes']}", f"{t['published']} published packages")
    with c3:
        render_metric_card("Accuracy Reviewer Score", f"{t['avgReviewerScore']}%", f"{acc_rate} verified ({t['verifiedQuestions']}/{t['questions']})")
    with c4:
        render_metric_card("Avg. Quiz Score", f"{t['avgQuizScore']}%" if t["quizAttempts"] > 0 else "—", f"{t['quizAttempts']} graded attempts")

    st.markdown("<div style='height:12px'></div>", unsafe_allow_html=True)
    col_l, col_r = st.columns([3, 2], gap="large")

    with col_l:
        st.subheader("Question Verification by Difficulty")
        diff_dist = data["difficultyDistribution"]
        if not diff_dist:
            st.info("Generate a study package to populate difficulty verification analytics.")
        else:
            df_diff = pd.DataFrame(diff_dist)
            fig = go.Figure(
                data=[
                    go.Bar(name="Generated", x=df_diff["difficulty"], y=df_diff["total"], marker_color="#2563EB"),
                    go.Bar(name="RAG Verified", x=df_diff["difficulty"], y=df_diff["verified"], marker_color="#10B981"),
                ]
            )
            fig.update_layout(
                barmode="group",
                template="plotly_dark",
                paper_bgcolor="#111B2E",
                plot_bgcolor="#111B2E",
                margin=dict(l=20, r=20, t=20, b=20),
                height=320,
            )
            st.plotly_chart(fig, use_container_width=True)

    with col_r:
        st.subheader("Content Approval Statistics")
        st_dist = data["statusDistribution"]
        if not st_dist:
            st.info("No study packages recorded yet.")
        else:
            df_st = pd.DataFrame(st_dist)
            fig_pie = px.pie(
                df_st,
                values="count",
                names="status",
                hole=0.52,
                color_discrete_sequence=["#2563EB", "#7C3AED", "#10B981", "#F59E0B", "#EF4444", "#64748B"],
            )
            fig_pie.update_layout(
                template="plotly_dark",
                paper_bgcolor="#111B2E",
                plot_bgcolor="#111B2E",
                margin=dict(l=10, r=10, t=20, b=20),
                height=320,
            )
            st.plotly_chart(fig_pie, use_container_width=True)

    st.subheader("Recent Graded Quiz Attempts")
    attempts = data["recentAttempts"]
    if not attempts:
        st.info("No graded quiz attempts recorded yet. Take a quiz in **Take Quiz** or **My Library**.")
    else:
        df_att = pd.DataFrame(
            [
                {
                    "Learner": a["student_name"],
                    "Study Package": a["package_title"],
                    "Correct": f"{a['correct_answers']}/{a['total_questions']}",
                    "Score (%)": a["score_percent"],
                    "Completed": format_datetime(a["created_at"]),
                }
                for a in attempts
            ]
        )
        st.dataframe(df_att, use_container_width=True, hide_index=True)
