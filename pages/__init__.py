"""Page modules for StudyForge AI."""

from __future__ import annotations

from typing import Any
import streamlit as st

from services.database_service import list_packages_for_user


def navigate_to(page_id: str, package_id: str | None = None, doc_id: str | None = None) -> None:
    st.session_state["active_page"] = page_id
    if package_id:
        st.session_state["selected_package_id"] = package_id
    if doc_id:
        st.session_state["selected_doc_id"] = doc_id
    st.rerun()


def render_package_selector(user: dict[str, Any], key_suffix: str) -> str | None:
    packages = list_packages_for_user(user)
    if not packages:
        return None
    pkg_ids = [p["id"] for p in packages]
    labels = {p["id"]: f"{p['title']} [{p['status']}]" for p in packages}
    current = st.session_state.get("selected_package_id")
    if current not in pkg_ids:
        current = pkg_ids[0]
        st.session_state["selected_package_id"] = current

    chosen = st.selectbox(
        "Active Study Package",
        options=pkg_ids,
        index=pkg_ids.index(current),
        format_func=lambda pid: labels.get(pid, pid),
        key=f"pkg_select_{key_suffix}",
    )
    st.session_state["selected_package_id"] = chosen
    return chosen
