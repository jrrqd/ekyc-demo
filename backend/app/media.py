"""Case media on disk, outside the public web root."""

from __future__ import annotations

import base64
import os
import re
import shutil
import time
from pathlib import Path
from typing import Iterable, Optional

DATA_URL_RE = re.compile(
    r"^data:image/(jpeg|jpg|png|webp);base64,(.+)$", re.I | re.DOTALL
)
SAFE_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$", re.I)

# Allowed media filenames for a case.
ALLOWED_NAMES = frozenset(
    {
        "id_full.jpg",
        "id_portrait.jpg",
        "selfie_0.jpg",
        "selfie_1.jpg",
        "selfie_2.jpg",
        "selfie_3.jpg",
        "confirm.jpg",
    }
)


def media_root() -> Path:
    default = Path(__file__).resolve().parent.parent / "data" / "media"
    return Path(os.environ.get("LIVENESS_MEDIA_DIR", str(default))).resolve()


def retention_days() -> int:
    try:
        return max(1, int(os.environ.get("MEDIA_RETENTION_DAYS", "7")))
    except ValueError:
        return 7


def case_dir(case_id: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", case_id):
        raise ValueError("invalid case id")
    return media_root() / case_id


def decode_data_url(data_url: str) -> tuple[str, bytes]:
    m = DATA_URL_RE.match(data_url.strip())
    if not m:
        raise ValueError("invalid image data URL")
    subtype = m.group(1).lower()
    if subtype == "jpg":
        subtype = "jpeg"
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except Exception as e:
        raise ValueError("invalid base64 image") from e
    if len(raw) < 32 or len(raw) > 2_000_000:
        raise ValueError("image size out of range")
    return subtype, raw


def write_media(case_id: str, name: str, data_url: str) -> None:
    if name not in ALLOWED_NAMES:
        raise ValueError(f"disallowed media name: {name}")
    _subtype, raw = decode_data_url(data_url)
    dest_dir = case_dir(case_id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / name
    dest.write_bytes(raw)


def read_media(case_id: str, name: str) -> Optional[Path]:
    if name not in ALLOWED_NAMES:
        return None
    path = case_dir(case_id) / name
    if path.is_file() and path.is_relative_to(media_root()):
        return path
    return None


def list_media(case_id: str) -> list[str]:
    d = case_dir(case_id)
    if not d.is_dir():
        return []
    return sorted(p.name for p in d.iterdir() if p.is_file() and p.name in ALLOWED_NAMES)


def delete_case_media(case_id: str) -> None:
    d = case_dir(case_id)
    if d.is_dir() and d.is_relative_to(media_root()):
        shutil.rmtree(d, ignore_errors=True)


def purge_expired(now: Optional[float] = None) -> int:
    """Delete case media folders older than MEDIA_RETENTION_DAYS. Returns count."""
    root = media_root()
    if not root.is_dir():
        return 0
    cutoff = (now if now is not None else time.time()) - retention_days() * 86400
    removed = 0
    for child in root.iterdir():
        if not child.is_dir():
            continue
        try:
            mtime = child.stat().st_mtime
        except OSError:
            continue
        if mtime < cutoff:
            shutil.rmtree(child, ignore_errors=True)
            removed += 1
    return removed


def content_type_for(name: str) -> str:
    if name.endswith(".png"):
        return "image/png"
    if name.endswith(".webp"):
        return "image/webp"
    return "image/jpeg"


def ensure_media_root() -> None:
    media_root().mkdir(parents=True, exist_ok=True)
