"""Shared helper utilities for StudyForge AI."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any


def hash_password(password: str) -> str:
    """Hash password with Node-compatible scrypt salt:hex format."""
    salt = os.urandom(16).hex()
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=64)
    return f"{salt}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify scrypt password hash."""
    parts = (stored_hash or "").split(":")
    if len(parts) != 2:
        return False
    salt, key_hex = parts
    try:
        derived = hashlib.scrypt(
            password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=64
        )
        expected = bytes.fromhex(key_hex)
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def format_bytes(size: int | float) -> str:
    val = float(size or 0)
    if val < 1024:
        return f"{int(val)} B"
    if val < 1024 * 1024:
        return f"{val / 1024:.1f} KB"
    return f"{val / (1024 * 1024):.2f} MB"


def format_datetime(raw: str | datetime | None) -> str:
    if not raw:
        return "—"
    if isinstance(raw, datetime):
        return raw.strftime("%b %d, %H:%M")
    s = str(raw).strip()
    try:
        normalized = s.replace(" ", "T").replace("Z", "")
        dt = datetime.fromisoformat(normalized)
        return dt.strftime("%b %d, %H:%M")
    except Exception:
        return s[:16]


def parse_json_safe(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def resolve_safe_upload_path(stored_filename: str, base_dir: Path) -> Path:
    clean = Path(stored_filename).name
    base_resolved = base_dir.resolve()
    target = (base_resolved / clean).resolve()
    if base_resolved not in target.parents:
        raise ValueError("Invalid upload path.")
    return target
