"""Dark professional EdTech SaaS theme & reusable UI helpers for StudyForge AI."""

from __future__ import annotations

import html
import streamlit as st

CUSTOM_CSS = """
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap');

:root {
  --sf-bg: #0B1221;
  --sf-surface: #111B2E;
  --sf-surface-2: #16233B;
  --sf-border: #1E2E4A;
  --sf-text: #F1F5F9;
  --sf-muted: #94A3B8;
  --sf-primary: #2563EB;
  --sf-violet: #7C3AED;
  --sf-emerald: #10B981;
  --sf-amber: #F59E0B;
  --sf-red: #EF4444;
}

html, body, [class*="css"] {
  font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif;
  color: var(--sf-text);
}

h1, h2, h3, h4, .sf-display {
  font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif !important;
  letter-spacing: -0.02em;
}

code, pre, .sf-mono {
  font-family: 'JetBrains Mono', ui-monospace, monospace !important;
}

/* Hide default Streamlit deploy button & footer chrome */
#MainMenu { visibility: hidden; }
footer { visibility: hidden; }
[data-testid="stSidebarNav"] { display: none !important; }
header[data-testid="stHeader"] {
  background: rgba(11, 18, 33, 0.85);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--sf-border);
}

.stApp {
  background-color: var(--sf-bg);
}

section[data-testid="stSidebar"] {
  background-color: #080E1A;
  border-right: 1px solid var(--sf-border);
}

/* Metric cards */
.sf-card {
  background: var(--sf-surface);
  border: 1px solid var(--sf-border);
  border-radius: 12px;
  padding: 18px 20px;
  margin-bottom: 12px;
}

.sf-metric-card {
  background: linear-gradient(145deg, #111B2E 0%, #0F172A 100%);
  border: 1px solid var(--sf-border);
  border-radius: 12px;
  padding: 18px 20px;
}
.sf-metric-label {
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--sf-muted);
  margin-bottom: 6px;
}
.sf-metric-value {
  font-family: 'JetBrains Mono', monospace;
  font-size: 1.7rem;
  font-weight: 700;
  color: #F8FAFC;
  line-height: 1.1;
}
.sf-metric-sub {
  font-size: 0.75rem;
  color: #64748B;
  margin-top: 6px;
}

/* Status pills */
.sf-badge {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 600;
  font-family: 'JetBrains Mono', monospace;
  letter-spacing: 0.01em;
}
.sf-badge-green { background: rgba(16, 185, 129, 0.14); color: #34D399; border: 1px solid rgba(16, 185, 129, 0.35); }
.sf-badge-blue { background: rgba(37, 99, 235, 0.18); color: #60A5FA; border: 1px solid rgba(37, 99, 235, 0.4); }
.sf-badge-amber { background: rgba(245, 158, 11, 0.16); color: #FBBF24; border: 1px solid rgba(245, 158, 11, 0.35); }
.sf-badge-red { background: rgba(239, 68, 68, 0.16); color: #F87171; border: 1px solid rgba(239, 68, 68, 0.35); }
.sf-badge-violet { background: rgba(124, 58, 237, 0.18); color: #C084FC; border: 1px solid rgba(124, 58, 237, 0.4); }
.sf-badge-slate { background: rgba(148, 163, 184, 0.12); color: #CBD5E1; border: 1px solid rgba(148, 163, 184, 0.28); }

/* Page Hero Banner */
.sf-page-header {
  border-bottom: 1px solid var(--sf-border);
  padding-bottom: 14px;
  margin-bottom: 20px;
}
.sf-page-kicker {
  font-family: 'JetBrains Mono', monospace;
  font-size: 0.72rem;
  color: #60A5FA;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.sf-page-title {
  font-family: 'Plus Jakarta Sans', sans-serif;
  font-size: 1.65rem;
  font-weight: 800;
  color: #FFFFFF;
  margin: 4px 0 4px 0;
}
.sf-page-sub {
  font-size: 0.9rem;
  color: var(--sf-muted);
}

/* Primary Buttons */
div.stButton > button[kind="primary"] {
  background: linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%);
  border: 1px solid #3B82F6;
  color: #FFFFFF;
  font-weight: 600;
  border-radius: 8px;
}
div.stButton > button[kind="secondary"] {
  background: var(--sf-surface-2);
  border: 1px solid var(--sf-border);
  color: #E2E8F0;
  border-radius: 8px;
}
</style>
"""


def inject_theme() -> None:
    st.markdown(CUSTOM_CSS, unsafe_allow_html=True)


def render_page_header(kicker: str, title: str, subtitle: str) -> None:
    st.markdown(
        f"""
        <div class="sf-page-header">
          <div class="sf-page-kicker">{html.escape(kicker)}</div>
          <div class="sf-page-title">{html.escape(title)}</div>
          <div class="sf-page-sub">{html.escape(subtitle)}</div>
        </div>
        """,
        unsafe_allow_html=True,
    )


def render_metric_card(label: str, value: str | int, sub: str = "") -> None:
    st.markdown(
        f"""
        <div class="sf-metric-card">
          <div class="sf-metric-label">{html.escape(label)}</div>
          <div class="sf-metric-value">{html.escape(str(value))}</div>
          <div class="sf-metric-sub">{html.escape(sub)}</div>
        </div>
        """,
        unsafe_allow_html=True,
    )


def status_badge(status: str) -> str:
    s = (status or "").strip()
    lower = s.lower()
    if lower in {"verified", "approved", "published", "completed", "indexed", "extracted", "ocr_extracted", "online"}:
        cls = "sf-badge-green"
    elif lower in {"processing", "under ai review", "running", "indexing", "extracting"}:
        cls = "sf-badge-blue"
    elif lower in {"awaiting teacher approval", "needs revision", "revision requested", "waiting_approval", "embedding_pending", "warning"}:
        cls = "sf-badge-amber"
    elif lower in {"unsupported", "rejected", "failed", "offline", "error"}:
        cls = "sf-badge-red"
    elif "a2a" in lower:
        cls = "sf-badge-violet"
    else:
        cls = "sf-badge-slate"
    return f'<span class="sf-badge {cls}">{html.escape(s)}</span>'
