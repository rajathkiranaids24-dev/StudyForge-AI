"""Configuration and secret management for StudyForge AI (Streamlit + .env compatible)."""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from typing import Any, Callable, TypeVar

from dotenv import load_dotenv

load_dotenv()

T = TypeVar("T")

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
ASSETS_DIR = ROOT_DIR / "assets"
SAMPLES_DIR = ROOT_DIR / "samples"
N8N_WORKFLOW_PATH = ROOT_DIR / "n8n" / "studyforge-workflow.json"


def get_secret(key: str, default: str = "") -> str:
    """Safely read a setting from Streamlit session override, st.secrets, or environment."""
    try:
        import streamlit as st

        # Check runtime session override (set via Settings page without persisting secrets)
        overrides = st.session_state.get("_env_overrides", {})
        if key in overrides and str(overrides[key]).strip():
            return str(overrides[key]).strip()

        try:
            if key in st.secrets:
                val = str(st.secrets[key]).strip()
                if val:
                    return val
        except Exception:
            pass
    except Exception:
        pass

    val = os.environ.get(key, "").strip()
    return val if val else default


def get_gemini_api_key() -> str:
    key = get_secret("GEMINI_API_KEY", "")
    if not key or key in {"MY_GEMINI_API_KEY", "YOUR_GEMINI_API_KEY"} or len(key) < 12:
        return ""
    return key


def is_gemini_configured() -> bool:
    return bool(get_gemini_api_key())


def get_active_gemini_model() -> str:
    model = get_secret("GEMINI_MODEL", "gemini-3.5-flash-lite")
    if "2.5-flash-lite" in model:
        return "gemini-3.5-flash-lite"
    return model


def get_active_embedding_model() -> str:
    return get_secret("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")


def get_database_url() -> str:
    db_url = get_secret("DATABASE_URL", "")
    if db_url:
        # Normalize postgres:// to postgresql:// for SQLAlchemy 2.x
        if db_url.startswith("postgres://"):
            db_url = "postgresql://" + db_url[len("postgres://") :]
        return db_url

    db_path = get_secret("DATABASE_PATH", "./data/studyforge.db")
    resolved = Path(db_path)
    if not resolved.is_absolute():
        resolved = ROOT_DIR / resolved
    resolved.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{resolved.as_posix()}"


def get_a2a_sme_url() -> str:
    return get_secret("A2A_SME_URL", "").rstrip("/")


def get_n8n_webhook_url() -> str:
    return get_secret("N8N_WEBHOOK_URL", "")


def get_n8n_webhook_secret() -> str:
    return get_secret("N8N_WEBHOOK_SECRET", "")


def get_chroma_url() -> str:
    return get_secret("CHROMA_URL", "").rstrip("/")


def mask_secret(val: str) -> str:
    if not val:
        return "Not configured"
    if len(val) <= 8:
        return "••••"
    return f"{val[:4]}••••{val[-4:]}"


def get_gemini_client():
    """Return a configured google.genai.Client or raise a clear configuration error."""
    api_key = get_gemini_api_key()
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY is not configured. Add it to .streamlit/secrets.toml, .env, or enter it in Settings."
        )
    from google import genai

    return genai.Client(api_key=api_key)


def _is_model_not_found(err: Exception) -> bool:
    msg = str(err).lower()
    return "404" in msg or "not found" in msg or "is not supported" in msg


def _is_retryable_error(err: Exception) -> bool:
    msg = str(err).lower()
    return any(
        token in msg
        for token in ("429", "500", "503", "504", "unavailable", "timeout", "resource_exhausted")
    )


def call_with_retry(fn: Callable[[], T], max_retries: int = 2, base_delay: float = 1.0) -> T:
    last_err: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            return fn()
        except Exception as exc:
            last_err = exc
            if not _is_retryable_error(exc) or attempt == max_retries:
                raise
            time.sleep(base_delay * (2**attempt))
    assert last_err is not None
    raise last_err


def generate_with_model_fallback(
    contents: Any,
    config: Any = None,
) -> Any:
    """Call Gemini generate_content with automatic retry and model fallback on 404."""
    client = get_gemini_client()
    primary = get_active_gemini_model()
    candidates = list(dict.fromkeys([primary, "gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash"]))

    last_err: Exception | None = None
    for model in candidates:
        try:
            return call_with_retry(
                lambda m=model: client.models.generate_content(
                    model=m,
                    contents=contents,
                    config=config,
                )
            )
        except Exception as exc:
            last_err = exc
            if not _is_model_not_found(exc):
                raise
    assert last_err is not None
    raise last_err


def embed_with_model_fallback(text: str) -> list[float]:
    """Call Gemini embed_content with automatic retry and embedding model fallback."""
    client = get_gemini_client()
    primary = get_active_embedding_model()
    candidates = list(dict.fromkeys([primary, "gemini-embedding-001", "text-embedding-004"]))

    last_err: Exception | None = None
    for model in candidates:
        try:
            res = call_with_retry(
                lambda m=model: client.models.embed_content(
                    model=m,
                    contents=text.strip() or "empty",
                )
            )
            if res.embeddings and res.embeddings[0].values:
                return list(res.embeddings[0].values)
        except Exception as exc:
            last_err = exc
            if not _is_model_not_found(exc):
                raise
    if last_err is not None:
        raise last_err
    raise RuntimeError("Gemini embedding model returned an empty vector.")


def extract_json(raw_text: str | None, label: str) -> Any:
    """Parse structured JSON returned by Gemini, stripping code fences if present."""
    if not raw_text or not raw_text.strip():
        raise ValueError(f"Empty JSON response received from {label}.")
    trimmed = raw_text.strip()
    fenced = re.match(r"^```(?:json)?\s*([\s\S]*?)\s*```$", trimmed, flags=re.IGNORECASE)
    candidate = fenced.group(1).strip() if fenced else trimmed
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        first = candidate.find("{")
        last = candidate.rfind("}")
        if first != -1 and last > first:
            try:
                return json.loads(candidate[first : last + 1])
            except json.JSONDecodeError as err:
                raise ValueError(f"Failed to parse structured JSON from {label}: {err}") from err
        raise ValueError(f"Failed to parse structured JSON from {label}.")
