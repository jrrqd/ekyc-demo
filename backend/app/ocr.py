"""OCR proxy via coding_plan/vlm. Images never hit disk.

Provider-facing details stay in logs only. Exception messages and HTTP detail
codes use generic wording so a leaked error cannot name the upstream vendor.
"""

from __future__ import annotations

import json
import logging
import os
import re
import socket
import time
import urllib.error
import urllib.request
from typing import Any, Optional

from pydantic import BaseModel, Field

log = logging.getLogger("liveness.ocr")
# uvicorn only prints its own access log. Attach a handler so OCR lines
# (including the success line) show up in the service journal.
if not log.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    log.addHandler(_handler)
    log.setLevel(logging.INFO)

OCR_MAX_BYTES = 1_500_000
DATA_URL_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,", re.I)
# Strip vendor tokens from anything that might leave this module.
_VENDOR_RE = re.compile(r"minimax", re.I)
# Two attempts at ~25s each stay under nginx's default 60s proxy_read_timeout.
OCR_ATTEMPT_TIMEOUT_S = 25.0
OCR_MAX_ATTEMPTS = 2


class OcrTimeoutError(RuntimeError):
    """Raised when every attempt timed out. Mapped to HTTP 504 by the route."""


class KtpFields(BaseModel):
    nik: Optional[str] = Field(None, max_length=32)
    nama: Optional[str] = Field(None, max_length=120)
    tempat_lahir: Optional[str] = Field(None, max_length=80)
    tanggal_lahir: Optional[str] = Field(None, max_length=32)
    jenis_kelamin: Optional[str] = Field(None, max_length=32)
    alamat: Optional[str] = Field(None, max_length=200)
    rt_rw: Optional[str] = Field(None, max_length=32)
    kel_desa: Optional[str] = Field(None, max_length=80)
    kecamatan: Optional[str] = Field(None, max_length=80)
    agama: Optional[str] = Field(None, max_length=40)
    status_perkawinan: Optional[str] = Field(None, max_length=40)
    pekerjaan: Optional[str] = Field(None, max_length=80)
    kewarganegaraan: Optional[str] = Field(None, max_length=40)
    berlaku_hingga: Optional[str] = Field(None, max_length=40)
    provinsi: Optional[str] = Field(None, max_length=80)
    kota: Optional[str] = Field(None, max_length=80)


class PhilsysFields(BaseModel):
    pcn: Optional[str] = Field(None, max_length=40)
    full_name: Optional[str] = Field(None, max_length=120)
    date_of_birth: Optional[str] = Field(None, max_length=32)
    sex: Optional[str] = Field(None, max_length=16)
    address: Optional[str] = Field(None, max_length=200)
    nationality: Optional[str] = Field(None, max_length=40)
    blood_type: Optional[str] = Field(None, max_length=8)
    marital_status: Optional[str] = Field(None, max_length=40)


KTP_PROMPT = (
    "You are an OCR engine for Indonesian KTP identity cards. "
    "Return ONLY a JSON object with keys: nik, nama, tempat_lahir, "
    "tanggal_lahir (DD-MM-YYYY), jenis_kelamin, alamat, rt_rw, kel_desa, "
    "kecamatan, agama, status_perkawinan, pekerjaan, kewarganegaraan, "
    "berlaku_hingga, provinsi, kota. Use null for unreadable fields. "
    "No markdown fences, no commentary."
)

PHILSYS_PROMPT = (
    "You are an OCR engine for Philippine PhilSys National ID cards. "
    "Return ONLY a JSON object with keys: pcn, full_name, date_of_birth "
    "(YYYY-MM-DD or DD-MM-YYYY), sex, address, nationality, blood_type, "
    "marital_status. Use null for unreadable fields. "
    "No markdown fences, no commentary."
)


def _api_host() -> str:
    return os.environ.get("MINIMAX_API_HOST", "https://api.minimax.io").rstrip("/")


def _api_key() -> str:
    return os.environ.get("MINIMAX_API_KEY", "").strip()


def _scrub(text: str) -> str:
    """Remove vendor tokens from strings that may leave this module."""
    return _VENDOR_RE.sub("upstream", text)


def extract_json_object(text: str) -> dict[str, Any]:
    """Pull the first JSON object out of a model reply that may wrap it."""
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object in model response")
    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("model response is not an object")
    return parsed


def _is_retryable(exc: BaseException) -> bool:
    if isinstance(exc, OcrTimeoutError):
        return True
    msg = str(exc).lower()
    if "empty reply" in msg or "timeout" in msg or "unreachable" in msg:
        return True
    if "http 5" in msg:
        return True
    return False


def _call_vlm_once(
    prompt: str,
    image_data_url: str,
    *,
    timeout_s: float,
    attempt: int,
) -> str:
    key = _api_key()
    if not key:
        raise RuntimeError("OCR not configured")

    if not DATA_URL_RE.match(image_data_url):
        raise ValueError("image must be a data:image/(jpeg|png|webp);base64 URL")

    image_bytes = len(image_data_url.encode("utf-8"))
    if image_bytes > OCR_MAX_BYTES:
        raise ValueError("image exceeds size limit")

    body = json.dumps({"prompt": prompt, "image_url": image_data_url}).encode("utf-8")
    req = urllib.request.Request(
        f"{_api_host()}/v1/coding_plan/vlm",
        data=body,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "MM-API-Source": "ekyc-demo",
        },
        method="POST",
    )

    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            # read() can raise TimeoutError independently of URLError.
            payload = resp.read().decode("utf-8")
            raw = json.loads(payload)
    except urllib.error.HTTPError as e:
        elapsed = time.monotonic() - started
        detail = e.read()[:400].decode("utf-8", errors="replace")
        log.warning(
            "OCR upstream HTTP %s attempt=%s elapsed=%.2fs size=%s body=%s",
            e.code,
            attempt,
            elapsed,
            image_bytes,
            _scrub(detail)[:300],
        )
        if e.code >= 500:
            raise RuntimeError(f"ocr HTTP {e.code}") from e
        raise RuntimeError(f"ocr HTTP {e.code}") from e
    except (TimeoutError, socket.timeout) as e:
        elapsed = time.monotonic() - started
        log.warning(
            "OCR upstream timeout attempt=%s elapsed=%.2fs size=%s",
            attempt,
            elapsed,
            image_bytes,
        )
        raise OcrTimeoutError("ocr timeout") from e
    except urllib.error.URLError as e:
        elapsed = time.monotonic() - started
        reason = _scrub(str(e.reason))
        # urlopen may wrap a timeout as URLError(reason=timeout(...)).
        if isinstance(e.reason, (TimeoutError, socket.timeout)) or "timed out" in reason.lower():
            log.warning(
                "OCR upstream timeout attempt=%s elapsed=%.2fs size=%s reason=%s",
                attempt,
                elapsed,
                image_bytes,
                reason[:200],
            )
            raise OcrTimeoutError("ocr timeout") from e
        log.warning(
            "OCR upstream unreachable attempt=%s elapsed=%.2fs size=%s reason=%s",
            attempt,
            elapsed,
            image_bytes,
            reason[:200],
        )
        raise RuntimeError("ocr unreachable") from e

    elapsed = time.monotonic() - started
    base = raw.get("base_resp") if isinstance(raw, dict) else None
    if isinstance(base, dict):
        code = base.get("status_code", -1)
        if code != 0:
            msg = _scrub(str(base.get("status_msg", "")))
            log.warning(
                "OCR upstream base_resp code=%s msg=%s attempt=%s elapsed=%.2fs size=%s",
                code,
                msg[:200],
                attempt,
                elapsed,
                image_bytes,
            )
            raise RuntimeError(f"ocr error {code}")

    content = raw.get("content") if isinstance(raw, dict) else None
    if not isinstance(content, str) or not content.strip():
        snippet = _scrub(json.dumps(raw)[:300]) if isinstance(raw, dict) else ""
        log.warning(
            "OCR upstream empty reply attempt=%s elapsed=%.2fs size=%s reply=%s",
            attempt,
            elapsed,
            image_bytes,
            snippet,
        )
        raise RuntimeError("ocr empty reply")

    log.info(
        "OCR upstream ok attempt=%s elapsed=%.2fs size=%s",
        attempt,
        elapsed,
        image_bytes,
    )
    return content


def call_minimax_vlm(
    prompt: str,
    image_data_url: str,
    timeout_s: float = OCR_ATTEMPT_TIMEOUT_S,
) -> str:
    """Call the VLM with one retry on empty reply, timeout, or 5xx.

    The public name is kept for existing monkeypatches in tests.
    """
    last: BaseException | None = None
    for attempt in range(1, OCR_MAX_ATTEMPTS + 1):
        try:
            return _call_vlm_once(
                prompt,
                image_data_url,
                timeout_s=timeout_s,
                attempt=attempt,
            )
        except (OcrTimeoutError, RuntimeError) as e:
            last = e
            if attempt < OCR_MAX_ATTEMPTS and _is_retryable(e):
                log.info("OCR upstream retrying after: %s", _scrub(str(e)))
                continue
            raise
    assert last is not None
    raise last


def run_ocr(doc_type: str, image_data_url: str) -> dict[str, Any]:
    if doc_type == "ktp":
        prompt = KTP_PROMPT
        model = KtpFields
    elif doc_type == "philsys":
        prompt = PHILSYS_PROMPT
        model = PhilsysFields
    else:
        raise ValueError(f"unsupported docType: {doc_type}")

    content = call_minimax_vlm(prompt, image_data_url)
    fields_raw = extract_json_object(content)
    fields = model.model_validate(fields_raw).model_dump()

    warnings: list[str] = []
    required = (
        ("nik", "nama", "tanggal_lahir")
        if doc_type == "ktp"
        else ("pcn", "full_name", "date_of_birth")
    )
    for key in required:
        if not fields.get(key):
            warnings.append(f"missing:{key}")

    return {"docType": doc_type, "fields": fields, "warnings": warnings}
