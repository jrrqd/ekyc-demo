"""Local OCR via Tesseract 5 (ind+eng) with deterministic KTP & PhilSys parsers.

Images are piped directly to Tesseract over stdin and never hit disk.
No external LLM or API key is required.
"""

from __future__ import annotations

import base64
import logging
import os
import re
import shutil
import subprocess
import time
from typing import Any, Optional

from pydantic import BaseModel, Field

log = logging.getLogger("liveness.ocr")
if not log.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    log.addHandler(_handler)
    log.setLevel(logging.INFO)

OCR_MAX_BYTES = 1_500_000
DATA_URL_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,", re.I)
OCR_TIMEOUT_S = float(os.environ.get("OCR_TIMEOUT_S", "20"))


class OcrTimeoutError(RuntimeError):
    """Raised when Tesseract times out. Mapped to HTTP 504 by the route."""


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


def _tesseract_bin() -> str:
    return os.environ.get("TESSERACT_BIN", "tesseract").strip() or "tesseract"


def _tesseract_lang() -> str:
    return os.environ.get("OCR_LANG", "ind+eng").strip() or "ind+eng"


def _tesseract_psm() -> str:
    return os.environ.get("OCR_PSM", "6").strip() or "6"


def is_ocr_configured() -> bool:
    """Return True when the Tesseract binary is available on PATH or configured path."""
    return shutil.which(_tesseract_bin()) is not None


def decode_data_url(image_data_url: str) -> bytes:
    if not DATA_URL_RE.match(image_data_url):
        raise ValueError("image must be a data:image/(jpeg|png|webp);base64 URL")
    if len(image_data_url.encode("utf-8")) > OCR_MAX_BYTES:
        raise ValueError("image exceeds size limit")
    b64 = image_data_url.split(",", 1)[1]
    try:
        raw = base64.b64decode(b64, validate=True)
    except Exception as e:
        raise ValueError("invalid base64 image payload") from e
    if not raw:
        raise ValueError("empty image payload")
    return raw


def run_tesseract(
    image_bytes: bytes,
    *,
    lang: Optional[str] = None,
    psm: Optional[str] = None,
    timeout_s: float = OCR_TIMEOUT_S,
) -> str:
    """Run Tesseract over stdin/stdout so ID images never touch disk."""
    binary = _tesseract_bin()
    if shutil.which(binary) is None:
        raise RuntimeError("OCR not configured")

    cmd = [
        binary,
        "stdin",
        "stdout",
        "-l",
        lang or _tesseract_lang(),
        "--psm",
        psm or _tesseract_psm(),
    ]
    started = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            input=image_bytes,
            capture_output=True,
            timeout=timeout_s,
            check=False,
        )
    except FileNotFoundError as e:
        raise RuntimeError("OCR not configured") from e
    except subprocess.TimeoutExpired as e:
        elapsed = time.monotonic() - started
        log.warning("OCR timeout elapsed=%.2fs size=%s", elapsed, len(image_bytes))
        raise OcrTimeoutError("ocr timeout") from e

    elapsed = time.monotonic() - started
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        log.warning(
            "OCR failed rc=%s elapsed=%.2fs size=%s err=%s",
            proc.returncode,
            elapsed,
            len(image_bytes),
            err[:200],
        )
        raise RuntimeError("ocr failed")

    text = proc.stdout.decode("utf-8", errors="replace")
    log.info(
        "OCR ok elapsed=%.2fs size=%s chars=%s",
        elapsed,
        len(image_bytes),
        len(text),
    )
    return text


# --------------------------------------------------------------------------
# Deterministic parsers
# --------------------------------------------------------------------------
_DIGIT_FIX = str.maketrans(
    {
        "O": "0",
        "o": "0",
        "Q": "0",
        "D": "0",
        "I": "1",
        "l": "1",
        "|": "1",
        "!": "1",
        "Z": "2",
        "z": "2",
        "S": "5",
        "s": "5",
        "G": "6",
        "B": "8",
        "b": "6",
    }
)

_DATE_RE = re.compile(r"\b(\d{1,2})\s*[-/\.]\s*(\d{1,2})\s*[-/\.]\s*(\d{4})\b")
_ISO_DATE_RE = re.compile(r"\b(\d{4})\s*[-/\.]\s*(\d{1,2})\s*[-/\.]\s*(\d{1,2})\b")
_MONTH_MAP = {
    "JANUARY": "01",
    "JAN": "01",
    "FEBRUARY": "02",
    "FEB": "02",
    "MARCH": "03",
    "MAR": "03",
    "APRIL": "04",
    "APR": "04",
    "MAY": "05",
    "JUNE": "06",
    "JUN": "06",
    "JULY": "07",
    "JUL": "07",
    "AUGUST": "08",
    "AUG": "08",
    "SEPTEMBER": "09",
    "SEP": "09",
    "SEPT": "09",
    "OCTOBER": "10",
    "OCT": "10",
    "NOVEMBER": "11",
    "NOV": "11",
    "DECEMBER": "12",
    "DEC": "12",
}
_MONTH_NAME_RE = re.compile(
    r"\b("
    + "|".join(sorted(_MONTH_MAP.keys(), key=len, reverse=True))
    + r")\.?\s+(\d{1,2}),?\s+(\d{4})\b",
    re.I,
)


def _clean_val(val: Optional[str]) -> Optional[str]:
    if val is None:
        return None
    s = re.sub(r"^[\s:;=\-\.\|]+", "", val)
    s = re.sub(r"\s+", " ", s).strip()
    return s or None


def _normalize_nik(raw: str) -> Optional[str]:
    candidate = raw.translate(_DIGIT_FIX)
    digits = re.sub(r"\D", "", candidate)
    if len(digits) == 16:
        return digits
    m = re.search(r"\d{16}", digits)
    return m.group(0) if m else (digits[:16] if len(digits) >= 12 else None)


def _extract_after_label(line: str, pattern: str) -> Optional[str]:
    m = re.search(pattern, line, re.I)
    if not m:
        return None
    return _clean_val(line[m.end() :])


def parse_ktp_text(text: str) -> dict[str, Optional[str]]:
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]

    out: dict[str, Optional[str]] = {k: None for k in KtpFields.model_fields}

    for ln in lines:
        upper = ln.upper()

        if not out["provinsi"]:
            m = re.search(r"\bPROVINSI\s+(.+)$", ln, re.I)
            if m:
                out["provinsi"] = _clean_val(m.group(1))
                continue

        if not out["kota"]:
            m = re.search(r"\b((?:KOTA|KABUPATEN)\s+.+)$", ln, re.I)
            if m:
                out["kota"] = _clean_val(m.group(1))
                continue

        if not out["nik"] and re.search(r"\bN[I1l\|]K\b", upper):
            raw = _extract_after_label(ln, r"\bN[I1l\|]K\b\s*[:;=\-\.]?")
            if raw:
                nik = _normalize_nik(raw)
                if nik:
                    out["nik"] = nik
            continue

        if not out["nama"] and re.search(r"\bNAMA\b", upper):
            out["nama"] = _extract_after_label(ln, r"\bNAMA\b\s*[:;=\-\.]?")
            continue

        if not out["tanggal_lahir"] and re.search(r"TEMPAT|TGL\.?\s*LAHIR", upper):
            raw = _extract_after_label(
                ln, r"(?:TEMPAT\s*[/,\s]*)?TGL\.?\s*LAHIR\s*[:;=\-\.]?"
            )
            if raw:
                dm = _DATE_RE.search(raw)
                if dm:
                    dd, mm, yyyy = dm.group(1).zfill(2), dm.group(2).zfill(2), dm.group(3)
                    out["tanggal_lahir"] = f"{dd}-{mm}-{yyyy}"
                    place = raw[: dm.start()].rstrip(" ,.;:-")
                    out["tempat_lahir"] = _clean_val(place)
                elif "," in raw:
                    parts = raw.split(",", 1)
                    out["tempat_lahir"] = _clean_val(parts[0])
                    out["tanggal_lahir"] = _clean_val(parts[1])
                else:
                    out["tempat_lahir"] = _clean_val(raw)
            continue

        if not out["jenis_kelamin"] and re.search(r"JENIS\s*KELAM|KELAMIN", upper):
            raw = _extract_after_label(ln, r"(?:JENIS\s*)?KELAM[I1l]N\s*[:;=\-\.]?")
            if raw:
                # Strip trailing Gol. Darah segment on the same line.
                raw_no_blood = re.split(r"\bGOL\.?\s*DARAH\b", raw, flags=re.I)[0]
                ru = raw_no_blood.upper()
                if "PEREMPUAN" in ru or re.search(r"\bPR\b", ru):
                    out["jenis_kelamin"] = "PEREMPUAN"
                elif re.search(r"LAKI", ru):
                    out["jenis_kelamin"] = "LAKI-LAKI"
                else:
                    out["jenis_kelamin"] = _clean_val(raw_no_blood)
            continue

        if not out["rt_rw"] and re.search(r"RT\s*[/\\|]\s*RW|RTRW", upper):
            raw = _extract_after_label(ln, r"RT\s*[/\\|]?\s*RW\s*[:;=\-\.]?")
            if raw:
                m = re.search(r"([0-9OoIl]{1,3})\s*[/\\|\s\-]\s*([0-9OoIl]{1,3})", raw)
                if m:
                    rt = re.sub(r"\D", "", m.group(1).translate(_DIGIT_FIX)).zfill(3)
                    rw = re.sub(r"\D", "", m.group(2).translate(_DIGIT_FIX)).zfill(3)
                    out["rt_rw"] = f"{rt}/{rw}"
                else:
                    out["rt_rw"] = _clean_val(raw)
            continue

        if not out["alamat"] and re.search(r"\bALAMAT\b", upper):
            out["alamat"] = _extract_after_label(ln, r"\bALAMAT\b\s*[:;=\-\.]?")
            continue

        if not out["kel_desa"] and re.search(r"KEL\s*[/\\|]\s*DESA|\bDESA\b", upper):
            out["kel_desa"] = _extract_after_label(
                ln, r"(?:KEL\.?\s*[/\\|]\s*DESA|DESA)\s*[:;=\-\.]?"
            )
            continue

        if not out["kecamatan"] and re.search(r"\bKECAMATAN\b|\bKEC\.?\b", upper):
            out["kecamatan"] = _extract_after_label(
                ln, r"(?:KECAMATAN|KEC\.?)\s*[:;=\-\.]?"
            )
            continue

        if not out["agama"] and re.search(r"\bAGAMA\b", upper):
            out["agama"] = _extract_after_label(ln, r"\bAGAMA\b\s*[:;=\-\.]?")
            continue

        if not out["status_perkawinan"] and re.search(
            r"STATUS\s*PERKAWINAN|\bPERKAWINAN\b", upper
        ):
            raw = _extract_after_label(
                ln, r"(?:STATUS\s*)?PERKAWINAN\s*[:;=\-\.]?"
            )
            if raw:
                ru = raw.upper()
                if "BELUM KAWIN" in ru:
                    out["status_perkawinan"] = "BELUM KAWIN"
                elif "CERAI HIDUP" in ru:
                    out["status_perkawinan"] = "CERAI HIDUP"
                elif "CERAI MATI" in ru:
                    out["status_perkawinan"] = "CERAI MATI"
                elif "KAWIN" in ru:
                    out["status_perkawinan"] = "KAWIN"
                else:
                    out["status_perkawinan"] = raw
            continue

        if not out["pekerjaan"] and re.search(r"\bPEKERJAAN\b", upper):
            out["pekerjaan"] = _extract_after_label(ln, r"\bPEKERJAAN\b\s*[:;=\-\.]?")
            continue

        if not out["kewarganegaraan"] and re.search(r"KEWARGANEGARAAN", upper):
            raw = _extract_after_label(ln, r"KEWARGANEGARAAN\s*[:;=\-\.]?")
            if raw:
                out["kewarganegaraan"] = "WNI" if "WNI" in raw.upper() else _clean_val(raw)
            continue

        if not out["berlaku_hingga"] and re.search(r"BERLAKU\s*HINGGA", upper):
            raw = _extract_after_label(ln, r"BERLAKU\s*HINGGA\s*[:;=\-\.]?")
            if raw:
                if "SEUMUR" in raw.upper() or "HIDUP" in raw.upper():
                    out["berlaku_hingga"] = "SEUMUR HIDUP"
                else:
                    out["berlaku_hingga"] = _clean_val(raw)
            continue

    # Fallback: if NIK label was missed, scan for a standalone 16-digit run.
    if not out["nik"]:
        for ln in lines:
            translated = ln.translate(_DIGIT_FIX)
            m = re.search(r"\b(\d{16})\b", translated)
            if m:
                out["nik"] = m.group(1)
                break

    return out


def parse_philsys_text(text: str) -> dict[str, Optional[str]]:
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]

    out: dict[str, Optional[str]] = {k: None for k in PhilsysFields.model_fields}

    last_name: Optional[str] = None
    given_names: Optional[str] = None
    middle_name: Optional[str] = None

    for idx, ln in enumerate(lines):
        upper = ln.upper()
        next_ln = lines[idx + 1] if idx + 1 < len(lines) else None

        if not out["pcn"]:
            m = re.search(r"\b(\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{4})\b", ln)
            if not m:
                m = re.search(r"\b(\d{12,16})\b", ln.translate(_DIGIT_FIX))
            if m:
                out["pcn"] = re.sub(r"\s+", "-", m.group(1).strip())

        if "FULL NAME" in upper and not out["full_name"]:
            val = _extract_after_label(ln, r"FULL\s*NAME\s*[:;]?")
            out["full_name"] = val or _clean_val(next_ln)
            continue

        if ("APELYIDO" in upper or "LAST NAME" in upper) and not last_name:
            val = _extract_after_label(ln, r"(?:APELYIDO\s*/\s*)?LAST\s*NAME\s*[:;]?")
            last_name = val or _clean_val(next_ln)
            continue

        if ("MGA PANGALAN" in upper or "GIVEN NAME" in upper) and not given_names:
            val = _extract_after_label(
                ln, r"(?:MGA\s*PANGALAN\s*/\s*)?GIVEN\s*NAMES?\s*[:;]?"
            )
            given_names = val or _clean_val(next_ln)
            continue

        if ("GITNANG" in upper or "MIDDLE NAME" in upper) and not middle_name:
            val = _extract_after_label(
                ln, r"(?:GITNANG\s*APELYIDO\s*/\s*)?MIDDLE\s*NAME\s*[:;]?"
            )
            middle_name = val or _clean_val(next_ln)
            continue

        if not out["date_of_birth"] and ("DATE OF BIRTH" in upper or "KAPANGANAKAN" in upper):
            raw = _extract_after_label(
                ln, r"(?:PETSA\s*NG\s*KAPANGANAKAN\s*/\s*)?DATE\s*OF\s*BIRTH\s*[:;]?"
            ) or (next_ln or "")
            mm = _MONTH_NAME_RE.search(raw)
            if mm:
                mon = _MONTH_MAP[mm.group(1).upper().rstrip(".")]
                dd = mm.group(2).zfill(2)
                yyyy = mm.group(3)
                out["date_of_birth"] = f"{yyyy}-{mon}-{dd}"
            else:
                dm = _ISO_DATE_RE.search(raw)
                if dm:
                    out["date_of_birth"] = (
                        f"{dm.group(1)}-{dm.group(2).zfill(2)}-{dm.group(3).zfill(2)}"
                    )
                else:
                    dm2 = _DATE_RE.search(raw)
                    if dm2:
                        out["date_of_birth"] = (
                            f"{dm2.group(1).zfill(2)}-{dm2.group(2).zfill(2)}-{dm2.group(3)}"
                        )
            continue

        if not out["sex"] and re.search(r"\bSEX\b", upper):
            raw = _extract_after_label(ln, r"\bSEX\b\s*[:;]?") or ""
            if "FEMALE" in raw.upper():
                out["sex"] = "FEMALE"
            elif "MALE" in raw.upper():
                out["sex"] = "MALE"
            continue

        if not out["address"] and ("ADDRESS" in upper or "TIRAHAN" in upper):
            val = _extract_after_label(ln, r"(?:TIRAHAN\s*/\s*)?ADDRESS\s*[:;]?")
            out["address"] = val or _clean_val(next_ln)
            continue

        if not out["nationality"] and "NATIONALITY" in upper:
            out["nationality"] = _extract_after_label(ln, r"NATIONALITY\s*[:;]?")
            continue

        if not out["blood_type"] and "BLOOD TYPE" in upper:
            raw = _extract_after_label(ln, r"BLOOD\s*TYPE\s*[:;]?")
            if raw:
                bm = re.search(r"\b(AB|A|B|O)[+-]?\b", raw.upper())
                out["blood_type"] = bm.group(0) if bm else raw[:8]
            continue

        if not out["marital_status"] and "MARITAL STATUS" in upper:
            out["marital_status"] = _extract_after_label(ln, r"MARITAL\s*STATUS\s*[:;]?")
            continue

    if not out["full_name"] and (given_names or last_name):
        parts = [p for p in (given_names, middle_name, last_name) if p]
        out["full_name"] = " ".join(parts)

    return out


def run_ocr(doc_type: str, image_data_url: str) -> dict[str, Any]:
    if doc_type == "ktp":
        model = KtpFields
        parser = parse_ktp_text
        required = ("nik", "nama", "tanggal_lahir")
    elif doc_type == "philsys":
        model = PhilsysFields
        parser = parse_philsys_text
        required = ("pcn", "full_name", "date_of_birth")
    else:
        raise ValueError(f"unsupported docType: {doc_type}")

    image_bytes = decode_data_url(image_data_url)
    text = run_tesseract(image_bytes)
    fields_raw = parser(text)
    fields = model.model_validate(fields_raw).model_dump()

    warnings: list[str] = []
    for key in required:
        if not fields.get(key):
            warnings.append(f"missing:{key}")

    return {"docType": doc_type, "fields": fields, "warnings": warnings}
