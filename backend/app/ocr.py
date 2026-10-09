"""MiniMax coding_plan/vlm OCR proxy. Images never hit disk."""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Optional

from pydantic import BaseModel, Field

OCR_MAX_BYTES = 1_500_000
DATA_URL_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,", re.I)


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


def call_minimax_vlm(prompt: str, image_data_url: str, timeout_s: float = 60.0) -> str:
    key = _api_key()
    if not key:
        raise RuntimeError("MINIMAX_API_KEY is not configured")

    if not DATA_URL_RE.match(image_data_url):
        raise ValueError("image must be a data:image/(jpeg|png|webp);base64 URL")

    # Cap payload size before we spend a network call.
    if len(image_data_url.encode("utf-8")) > OCR_MAX_BYTES:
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
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read()[:400].decode("utf-8", errors="replace")
        raise RuntimeError(f"MiniMax HTTP {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"MiniMax unreachable: {e.reason}") from e

    base = raw.get("base_resp") if isinstance(raw, dict) else None
    if isinstance(base, dict):
        code = base.get("status_code", -1)
        if code != 0:
            msg = base.get("status_msg", "")
            raise RuntimeError(f"MiniMax error {code}: {msg}")

    content = raw.get("content") if isinstance(raw, dict) else None
    if not isinstance(content, str) or not content.strip():
        raise RuntimeError("MiniMax returned empty content")
    return content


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
