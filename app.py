"""StudyForge AI — Production Streamlit Application Entry Point."""

from __future__ import annotations

import streamlit as st

st.set_page_config(
    page_title="StudyForge AI — Multi-Agent Study Material & Quiz Generator",
    page_icon="🎓",
    layout="wide",
    initial_sidebar_state="expanded",
)

from pages import (
    accuracy_report,
    analytics,
    dashboard,
    my_library,
    quiz_generator,
    quiz_preview,
    settings,
    study_notes,
    take_quiz,
    teacher_approval,
    upload_materials,
)
from services.database_service import authenticate_user, init_database, list_packages_for_user, register_user
from utils.config import ASSETS_DIR
from utils.ui import inject_theme


@st.cache_resource
def _bootstrap_db() -> bool:
    init_database()
    return True


def _render_auth_screen() -> None:
    hero_img = ASSETS_DIR / "images" / "hero_studyforge_architecture_1796495250458.jpg"
    left, right = st.columns([6, 5], gap="large")

    with left:
        st.markdown(
            """
            <div class="sf-mono" style="color:#60A5FA;font-size:0.78rem;letter-spacing:0.06em;">
              MULTI-AGENT EDUCATIONAL INTELLIGENCE · RAG · A2A · HITL
            </div>
            <h1 style="font-size:2.3rem;line-height:1.15;margin:10px 0 14px 0;">
              Course-grounded study notes and verified quizzes, approved by educators.
            </h1>
            <p style="color:#94A3B8;font-size:0.98rem;line-height:1.6;">
              StudyForge AI pairs three independent Gemini agents (Content Analyst, Quiz Creator, and
              Accuracy Reviewer) with semantic RAG retrieval, A2A specialist verification, and mandatory
              teacher approval so zero unsupported questions ever reach students.
            </p>
            """,
            unsafe_allow_html=True,
        )
        if hero_img.exists():
            st.image(str(hero_img), use_container_width=True)

    with right:
        with st.container(border=True):
            st.subheader("Workspace Access")
            tab_reg, tab_login = st.tabs(["Create Account", "Sign In"])

            with tab_reg:
                with st.form("register_form"):
                    role = st.radio("Account Role", ["teacher", "student"], horizontal=True, format_func=lambda r: "Teacher / Faculty" if r == "teacher" else "Student")
                    full_name = st.text_input("Full Name", placeholder="Dr. Elena Vance")
                    email = st.text_input("Email Address", placeholder="faculty@university.edu")
                    password = st.text_input("Password", type="password", placeholder="Minimum 6 characters")
                    c1, c2 = st.columns(2)
                    with c1:
                        inst = st.text_input("Institution", value="StudyForge University")
                    with c2:
                        dept = st.text_input("Department / Program", value="Computer Science & Engineering")
                    reg_btn = st.form_submit_button("Create Account", type="primary", use_container_width=True)

                if reg_btn:
                    try:
                        user = register_user(
                            email=email,
                            password=password,
                            full_name=full_name,
                            role=role,
                            institution=inst,
                            department=dept,
                        )
                        st.session_state["user"] = user
                        st.session_state["active_page"] = "dashboard"
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))

            with tab_login:
                with st.form("login_form"):
                    l_email = st.text_input("Email Address", key="login_email")
                    l_pw = st.text_input("Password", type="password", key="login_pw")
                    login_btn = st.form_submit_button("Sign In", type="primary", use_container_width=True)

                if login_btn:
                    try:
                        user = authenticate_user(l_email, l_pw)
                        st.session_state["user"] = user
                        st.session_state["active_page"] = "dashboard"
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))


def main() -> None:
    inject_theme()
    _bootstrap_db()

    user = st.session_state.get("user")
    if not user:
        _render_auth_screen()
        return

    is_teacher = user["role"] == "teacher"
    nav_items = [
        ("dashboard", "1. Dashboard", True),
        ("upload", "2. Upload Study Materials", True),
        ("study_notes", "3. AI Study Notes", True),
        ("quiz_generator", "4. Quiz Generator", True),
        ("quiz_preview", "5. Quiz Preview", is_teacher),
        ("take_quiz", "6. Take Quiz", True),
        ("accuracy_report", "7. Accuracy Report", is_teacher),
        ("teacher_approval", "8. Teacher Approval", is_teacher),
        ("analytics", "9. Analytics", True),
        ("my_library", "10. My Library", True),
        ("settings", "11. Settings", True),
    ]
    allowed_items = [(pid, label) for pid, label, visible in nav_items if visible]
    allowed_ids = [pid for pid, _ in allowed_items]

    active_page = st.session_state.get("active_page", "dashboard")
    if active_page not in allowed_ids:
        active_page = "dashboard"
        st.session_state["active_page"] = active_page

    packages = list_packages_for_user(user)
    pending_cnt = sum(1 for p in packages if p["status"] == "Awaiting Teacher Approval")

    with st.sidebar:
        st.markdown(
            """
            <div style="padding:6px 0 12px 0;border-bottom:1px solid #1E2E4A;margin-bottom:12px;">
              <div style="font-family:'Plus Jakarta Sans',sans-serif;font-size:1.25rem;font-weight:800;color:#FFFFFF;">
                StudyForge AI
              </div>
              <div class="sf-mono" style="font-size:0.7rem;color:#60A5FA;">
                MULTI-AGENT RAG PLATFORM
              </div>
            </div>
            """,
            unsafe_allow_html=True,
        )

        if is_teacher and pending_cnt > 0:
            st.caption(f"Pending Teacher Approvals: **{pending_cnt}**")

        for pid, label in allowed_items:
            btn_type = "primary" if active_page == pid else "secondary"
            if st.button(label, key=f"nav_{pid}", type=btn_type, use_container_width=True):
                st.session_state["active_page"] = pid
                st.rerun()

        st.divider()
        st.markdown(
            f"**{user['fullName']}**  \n"
            f"<span style='font-size:0.78rem;color:#94A3B8;'>{user['role'].title()} · {user['institution']}</span>",
            unsafe_allow_html=True,
        )
        if st.button("Sign Out", key="nav_logout", use_container_width=True):
            for k in list(st.session_state.keys()):
                del st.session_state[k]
            st.rerun()

    page_router = {
        "dashboard": dashboard.render,
        "upload": upload_materials.render,
        "study_notes": study_notes.render,
        "quiz_generator": quiz_generator.render,
        "quiz_preview": quiz_preview.render,
        "take_quiz": take_quiz.render,
        "accuracy_report": accuracy_report.render,
        "teacher_approval": teacher_approval.render,
        "analytics": analytics.render,
        "my_library": my_library.render,
        "settings": settings.render,
    }
    page_router[active_page](user)


if __name__ == "__main__":
    main()
