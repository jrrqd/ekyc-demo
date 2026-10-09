"""Reviewer passcode login with an HMAC-signed cookie."""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from typing import Optional

COOKIE_NAME = "ekyc_reviewer"
COOKIE_TTL_S = 8 * 60 * 60


def _secret() -> bytes:
    raw = os.environ.get("REVIEW_SECRET", "").strip()
    if not raw:
        # Deterministic fallback for local/dev only. Production must set it.
        raw = "dev-only-review-secret-change-me"
    return raw.encode("utf-8")


def passcode_ok(provided: str) -> bool:
    expected = os.environ.get("REVIEWER_PASSCODE", "").strip()
    if not expected:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def mint_cookie(display_name: str, now: Optional[float] = None) -> str:
    """Return cookie value: name|exp|sig."""
    ts = int(now if now is not None else time.time())
    exp = ts + COOKIE_TTL_S
    name = display_name.strip()[:64] or "reviewer"
    # Keep the name cookie-safe.
    name = "".join(c if c.isalnum() or c in "-_ ." else "_" for c in name)
    payload = f"{name}|{exp}"
    sig = hmac.new(_secret(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}|{sig}"


def read_cookie(value: Optional[str], now: Optional[float] = None) -> Optional[str]:
    """Return display name if the cookie is valid, else None."""
    if not value:
        return None
    parts = value.split("|")
    if len(parts) != 3:
        return None
    name, exp_s, sig = parts
    try:
        exp = int(exp_s)
    except ValueError:
        return None
    ts = now if now is not None else time.time()
    if ts > exp:
        return None
    payload = f"{name}|{exp_s}"
    expected = hmac.new(_secret(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    return name
