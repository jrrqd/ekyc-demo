"""eKYC demo backend.

Serves the SPA, stores liveness session JSON, proxies ID OCR to MiniMax,
and hosts the human-in-the-loop review console. Images for review cases live
on disk outside the public web root and are never served statically.
"""

from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth as reviewer_auth
from . import cases as case_store
from . import media as media_store
from .env import load_dotenv
from .ocr import OCR_MAX_BYTES, OcrTimeoutError, run_ocr
from .rate_limit import RateLimiter

BASE = Path(__file__).parent.resolve()
load_dotenv(BASE.parent / ".env")

DB_FILE = os.environ.get("LIVENESS_DB", str(BASE / "liveness.db"))
DIST_DIR = Path(os.environ.get("LIVENESS_DIST", BASE.parent / "frontend" / "dist")).resolve()
SITE_BASE = os.environ.get("LIVENESS_BASE", "/liveness").rstrip("/")

IMMUTABLE_DIRS = ("assets", f"{SITE_BASE.lstrip('/')}/wasm")
IMMUTABLE_MAX_AGE = 31_536_000

VERDICTS = ("genuine", "review", "spoof", "fail")
DECISIONS = ("approved", "review", "rejected")

ocr_limiter = RateLimiter(int(os.environ.get("OCR_RATE_PER_MIN", "6")))
case_limiter = RateLimiter(int(os.environ.get("CASE_RATE_PER_MIN", "10")))
login_limiter = RateLimiter(int(os.environ.get("LOGIN_RATE_PER_MIN", "10")))

_last_purge_at = 0.0


# --------------------------------------------------------------------------
# Storage
# --------------------------------------------------------------------------
def init_db() -> None:
    Path(DB_FILE).parent.mkdir(parents=True, exist_ok=True)
    media_store.ensure_media_root()
    with sqlite3.connect(DB_FILE) as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                session_id        TEXT PRIMARY KEY,
                duration_s        INTEGER NOT NULL,
                started_at        TEXT NOT NULL,
                ended_at          TEXT NOT NULL,
                score             REAL NOT NULL,
                verdict           TEXT NOT NULL,
                signals_json      TEXT NOT NULL,
                pad_json          TEXT NOT NULL,
                challenges_json   TEXT NOT NULL,
                provenance_json   TEXT,
                created_at        REAL NOT NULL
            )
            """
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS sessions_created_at ON sessions(created_at)"
        )
        _migrate(con)
        case_store.init_case_tables(con)
        con.commit()


MIGRATIONS: tuple[tuple[str, str], ...] = (
    ("provenance_json", "TEXT"),
    ("flow", "TEXT"),
    ("doc_type", "TEXT"),
    ("match_score", "REAL"),
    ("decision", "TEXT"),
    ("document_json", "TEXT"),
)


def _migrate(con: sqlite3.Connection) -> None:
    existing = {row[1] for row in con.execute("PRAGMA table_info(sessions)")}
    for column, ddl in MIGRATIONS:
        if column not in existing:
            con.execute(f"ALTER TABLE sessions ADD COLUMN {column} {ddl}")


@contextmanager
def db() -> Iterator[sqlite3.Connection]:
    con = sqlite3.connect(DB_FILE, timeout=10)
    con.row_factory = sqlite3.Row
    # WAL + NORMAL is safe for this demo and cuts fsync cost on the VPS.
    con.execute("PRAGMA busy_timeout = 5000")
    con.execute("PRAGMA synchronous = NORMAL")
    try:
        yield con
    finally:
        con.close()


def _maybe_purge() -> None:
    global _last_purge_at
    now = time.time()
    if now - _last_purge_at < 3600:
        return
    _last_purge_at = now
    media_store.purge_expired(now)
    # Keep SQLite in sync so purged cases do not linger in the pending queue
    # with broken media links.
    with db() as con:
        case_store.mark_expired_media_deleted(con, now=now)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    if request.client:
        return request.client.host
    return "unknown"


# --------------------------------------------------------------------------
# Request models
# --------------------------------------------------------------------------
class SignalResult(BaseModel):
    kind: str = Field(..., max_length=32)
    status: str = Field(..., max_length=16)
    weight: float = Field(..., ge=0, le=1)
    observed: int = Field(..., ge=0, le=1000)
    required: int = Field(..., ge=0, le=1000)
    passedAtMs: Optional[int] = Field(None, ge=0, le=3_600_000)
    notes: Optional[str] = Field(None, max_length=200)


class PadFinding(BaseModel):
    kind: str = Field(..., max_length=32)
    fired: bool
    metric: float
    threshold: float
    notes: Optional[str] = Field(None, max_length=200)


class ChallengeRecord(BaseModel):
    prompt: str = Field(..., max_length=120)
    issuedAtMs: int = Field(..., ge=0)
    completedAtMs: Optional[int] = Field(None, ge=0)
    satisfied: bool


class SessionPayload(BaseModel):
    sessionId: str = Field(..., min_length=1, max_length=128)
    durationS: int = Field(..., ge=1, le=600)
    startedAtIso: str = Field(..., max_length=40)
    endedAtIso: str = Field(..., max_length=40)
    score: float = Field(..., ge=0, le=1)
    verdict: str = Field(...)
    signals: dict[str, SignalResult] = Field(..., max_length=16)
    pad: list[PadFinding] = Field(..., max_length=16)
    challenges: list[ChallengeRecord] = Field(..., max_length=8)
    provenance: Optional[dict[str, Any]] = Field(None, max_length=32)
    flow: Optional[str] = Field(None, max_length=32)
    docType: Optional[str] = Field(None, max_length=32)
    matchScore: Optional[float] = Field(None, ge=-1, le=1)
    decision: Optional[str] = Field(None, max_length=32)
    document: Optional[dict[str, Any]] = Field(None, max_length=64)

    def normalized_verdict(self) -> str:
        return self.verdict if self.verdict in VERDICTS else "fail"

    def normalized_decision(self) -> Optional[str]:
        if self.decision is None:
            return None
        return self.decision if self.decision in DECISIONS else "rejected"


class OcrRequest(BaseModel):
    docType: str = Field(..., max_length=16)
    image: str = Field(..., min_length=32, max_length=OCR_MAX_BYTES)


class CaseImages(BaseModel):
    id_full: Optional[str] = Field(None, max_length=2_000_000)
    id_portrait: Optional[str] = Field(None, max_length=2_000_000)
    selfie_0: Optional[str] = Field(None, max_length=2_000_000)
    selfie_1: Optional[str] = Field(None, max_length=2_000_000)
    selfie_2: Optional[str] = Field(None, max_length=2_000_000)
    selfie_3: Optional[str] = Field(None, max_length=2_000_000)
    confirm: Optional[str] = Field(None, max_length=2_000_000)


class CaseCreatePayload(BaseModel):
    docType: str = Field(..., max_length=16)
    automatedDecision: str = Field(..., max_length=32)
    matchScore: Optional[float] = Field(None, ge=-1, le=1)
    livenessVerdict: Optional[str] = Field(None, max_length=32)
    livenessScore: Optional[float] = Field(None, ge=0, le=1)
    document: Optional[dict[str, Any]] = Field(None, max_length=64)
    signals: Optional[dict[str, Any]] = Field(None, max_length=16)
    pad: Optional[list[Any]] = Field(None, max_length=16)
    challenges: Optional[list[Any]] = Field(None, max_length=8)
    session: Optional[dict[str, Any]] = Field(None, max_length=32)
    images: CaseImages


class ReviewLogin(BaseModel):
    displayName: str = Field(..., min_length=1, max_length=64)
    passcode: str = Field(..., min_length=1, max_length=128)


class TaskDecision(BaseModel):
    decision: str = Field(..., max_length=16)
    reason: Optional[str] = Field(None, max_length=400)


# --------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------
app = FastAPI(title="eKYC Demo", docs_url=None, redoc_url=None)
init_db()
media_store.purge_expired()

SECURITY_HEADERS_ENABLED = os.environ.get("LIVENESS_SECURITY_HEADERS", "0") == "1"

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob:; "
        "worker-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; "
        "font-src 'self' data:; "
        "media-src 'self' blob:; "
        "connect-src 'self'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'none'"
    ),
}


@app.middleware("http")
async def security_headers(request, call_next):
    response: Response = await call_next(request)
    if SECURITY_HEADERS_ENABLED:
        for key, value in SECURITY_HEADERS.items():
            response.headers.setdefault(key, value)
    return response


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


# --------------------------------------------------------------------------
# Sessions (legacy liveness-only results)
# --------------------------------------------------------------------------
@app.post("/api/sessions", status_code=201)
def create_session(p: SessionPayload) -> dict[str, str]:
    with db() as con:
        con.execute(
            """
            INSERT OR REPLACE INTO sessions
            (session_id, duration_s, started_at, ended_at, score, verdict,
             signals_json, pad_json, challenges_json, provenance_json,
             flow, doc_type, match_score, decision, document_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                p.sessionId,
                p.durationS,
                p.startedAtIso,
                p.endedAtIso,
                p.score,
                p.normalized_verdict(),
                json.dumps({k: v.model_dump() for k, v in p.signals.items()}),
                json.dumps([f.model_dump() for f in p.pad]),
                json.dumps([c.model_dump() for c in p.challenges]),
                json.dumps(p.provenance) if p.provenance else None,
                p.flow,
                p.docType,
                p.matchScore,
                p.normalized_decision(),
                json.dumps(p.document) if p.document else None,
                time.time(),
            ),
        )
        con.commit()
    return {"sessionId": p.sessionId}


@app.get("/api/sessions/{session_id}")
def get_session(session_id: str) -> dict[str, Any]:
    if len(session_id) > 128:
        raise HTTPException(status_code=404, detail="not found")
    with db() as con:
        row = con.execute(
            "SELECT * FROM sessions WHERE session_id = ?", (session_id,)
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="not found")
    return _row_to_dict(row)


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    keys = set(row.keys())
    out: dict[str, Any] = {
        "sessionId": row["session_id"],
        "durationS": row["duration_s"],
        "startedAtIso": row["started_at"],
        "endedAtIso": row["ended_at"],
        "score": row["score"],
        "verdict": row["verdict"],
        "signals": json.loads(row["signals_json"]),
        "pad": json.loads(row["pad_json"]),
        "challenges": json.loads(row["challenges_json"]),
    }
    if row["provenance_json"]:
        out["provenance"] = json.loads(row["provenance_json"])
    if "flow" in keys and row["flow"]:
        out["flow"] = row["flow"]
    if "doc_type" in keys and row["doc_type"]:
        out["docType"] = row["doc_type"]
    if "match_score" in keys and row["match_score"] is not None:
        out["matchScore"] = row["match_score"]
    if "decision" in keys and row["decision"]:
        out["decision"] = row["decision"]
    if "document_json" in keys and row["document_json"]:
        out["document"] = json.loads(row["document_json"])
    return out


# --------------------------------------------------------------------------
# OCR
# --------------------------------------------------------------------------
@app.post("/api/ocr")
def ocr(req: OcrRequest, request: Request) -> dict[str, Any]:
    _maybe_purge()
    if not ocr_limiter.allow(_client_ip(request)):
        raise HTTPException(status_code=429, detail="rate limit")
    if not os.environ.get("MINIMAX_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="OCR not configured")
    if req.docType not in ("ktp", "philsys"):
        raise HTTPException(status_code=422, detail="docType must be ktp or philsys")
    try:
        return run_ocr(req.docType, req.image)
    except ValueError as e:
        # Validation messages are ours (image format / size); safe to surface.
        raise HTTPException(status_code=422, detail=str(e)) from e
    except OcrTimeoutError:
        raise HTTPException(status_code=504, detail="ocr_timeout") from None
    except RuntimeError as e:
        msg = str(e)
        if "not configured" in msg:
            raise HTTPException(status_code=503, detail="OCR not configured") from e
        # Never forward upstream wording to the client.
        raise HTTPException(status_code=502, detail="ocr_unavailable") from e


# --------------------------------------------------------------------------
# Cases (visitor)
# --------------------------------------------------------------------------
@app.post("/api/cases", status_code=201)
def create_case(payload: CaseCreatePayload, request: Request) -> dict[str, str]:
    _maybe_purge()
    if not case_limiter.allow(_client_ip(request)):
        raise HTTPException(status_code=429, detail="rate limit")
    if payload.docType not in ("ktp", "philsys"):
        raise HTTPException(status_code=422, detail="docType must be ktp or philsys")
    if payload.automatedDecision not in DECISIONS:
        raise HTTPException(status_code=422, detail="invalid automatedDecision")

    images = {
        "id_full.jpg": payload.images.id_full,
        "id_portrait.jpg": payload.images.id_portrait,
        "selfie_0.jpg": payload.images.selfie_0,
        "selfie_1.jpg": payload.images.selfie_1,
        "selfie_2.jpg": payload.images.selfie_2,
        "selfie_3.jpg": payload.images.selfie_3,
        "confirm.jpg": payload.images.confirm,
    }
    # Drop empty slots.
    images = {k: v for k, v in images.items() if v}

    body = {
        "docType": payload.docType,
        "automatedDecision": payload.automatedDecision,
        "matchScore": payload.matchScore,
        "livenessVerdict": payload.livenessVerdict,
        "livenessScore": payload.livenessScore,
        "document": payload.document,
        "signals": payload.signals,
        "pad": payload.pad,
        "challenges": payload.challenges,
        "session": payload.session,
    }
    try:
        with db() as con:
            return case_store.create_case(con, payload=body, images=images)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@app.get("/api/cases/by-token/{token}")
def get_case_by_token(token: str) -> dict[str, Any]:
    with db() as con:
        row = case_store.get_case_by_token(con, token)
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        out = case_store.row_to_case(row)
        out["tasks"] = case_store.list_tasks(con, row["case_id"])
        return out


@app.delete("/api/cases/by-token/{token}")
def delete_case_by_token(token: str) -> dict[str, str]:
    with db() as con:
        row = case_store.get_case_by_token(con, token)
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        case_store.delete_case_data(con, case_id=row["case_id"], actor="visitor")
    return {"status": "deleted"}


@app.get("/api/cases/{case_id}/media/{name}")
def get_case_media(case_id: str, name: str, request: Request) -> FileResponse:
    """Serve a case image only to the matching visitor token or a reviewer."""
    token = request.query_params.get("token")
    reviewer = reviewer_auth.read_cookie(request.cookies.get(reviewer_auth.COOKIE_NAME))

    with db() as con:
        row = case_store.get_case(con, case_id)
        if row is None or row["media_deleted"]:
            raise HTTPException(status_code=404, detail="not found")
        allowed = False
        if reviewer:
            allowed = True
        elif token:
            digest = case_store.hash_token(token)
            allowed = hmac_equal(digest, row["token_hash"])
        if not allowed:
            raise HTTPException(status_code=403, detail="forbidden")

    path = media_store.read_media(case_id, name)
    if path is None:
        raise HTTPException(status_code=404, detail="not found")
    return FileResponse(
        path,
        media_type=media_store.content_type_for(name),
        headers={"Cache-Control": "no-store"},
    )


def hmac_equal(a: str, b: str) -> bool:
    import hmac as _hmac

    return _hmac.compare_digest(a, b)


# --------------------------------------------------------------------------
# Reviewer console
# --------------------------------------------------------------------------
def _require_reviewer(request: Request) -> str:
    name = reviewer_auth.read_cookie(request.cookies.get(reviewer_auth.COOKIE_NAME))
    if not name:
        raise HTTPException(status_code=401, detail="login required")
    return name


@app.post("/api/review/login")
def review_login(body: ReviewLogin, request: Request, response: Response) -> dict[str, str]:
    if not login_limiter.allow(_client_ip(request)):
        raise HTTPException(status_code=429, detail="rate limit")
    if not os.environ.get("REVIEWER_PASSCODE", "").strip():
        raise HTTPException(status_code=503, detail="reviewer login not configured")
    if not reviewer_auth.passcode_ok(body.passcode):
        raise HTTPException(status_code=401, detail="invalid passcode")
    cookie = reviewer_auth.mint_cookie(body.displayName)
    response.set_cookie(
        key=reviewer_auth.COOKIE_NAME,
        value=cookie,
        httponly=True,
        samesite="strict",
        max_age=reviewer_auth.COOKIE_TTL_S,
        path="/",
    )
    return {"displayName": body.displayName.strip()[:64] or "reviewer"}


@app.post("/api/review/logout")
def review_logout(response: Response) -> dict[str, str]:
    response.delete_cookie(reviewer_auth.COOKIE_NAME, path="/")
    return {"status": "ok"}


@app.get("/api/review/me")
def review_me(request: Request) -> dict[str, str]:
    name = _require_reviewer(request)
    return {"displayName": name}


@app.get("/api/review/queue")
def review_queue(request: Request, status: str = "pending") -> dict[str, Any]:
    _require_reviewer(request)
    _maybe_purge()
    if status not in ("pending", "decided", "all"):
        raise HTTPException(status_code=422, detail="status filter")
    with db() as con:
        return {"items": case_store.queue(con, status_filter=status)}


@app.get("/api/review/cases/{case_id}")
def review_case(case_id: str, request: Request) -> dict[str, Any]:
    _require_reviewer(request)
    with db() as con:
        row = case_store.get_case(con, case_id)
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        out = case_store.row_to_case(row)
        out["tasks"] = case_store.list_tasks(con, case_id)
        out["audit"] = case_store.list_audit(con, case_id=case_id)
        return out


@app.post("/api/review/tasks/{task_id}/decision")
def review_decide(task_id: str, body: TaskDecision, request: Request) -> dict[str, Any]:
    actor = _require_reviewer(request)
    try:
        with db() as con:
            return case_store.decide_task(
                con,
                task_id=task_id,
                decision=body.decision,
                actor=actor,
                reason=body.reason,
            )
    except KeyError:
        raise HTTPException(status_code=404, detail="not found") from None
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@app.delete("/api/review/cases/{case_id}")
def review_delete_case(case_id: str, request: Request) -> dict[str, str]:
    actor = _require_reviewer(request)
    with db() as con:
        row = case_store.get_case(con, case_id)
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        case_store.delete_case_data(con, case_id=case_id, actor=actor)
    return {"status": "deleted"}


@app.get("/api/review/audit")
def review_audit(request: Request) -> dict[str, Any]:
    _require_reviewer(request)
    with db() as con:
        return {"items": case_store.list_audit(con)}


# --------------------------------------------------------------------------
# Static SPA
# --------------------------------------------------------------------------
def _cache_for(relative_path: str) -> str:
    normalized = relative_path.replace("\\", "/").lstrip("./")
    if any(
        normalized == d or normalized.startswith(f"{d}/")
        for d in IMMUTABLE_DIRS
    ):
        return f"public, max-age={IMMUTABLE_MAX_AGE}, immutable"
    return "no-cache"


if not DIST_DIR.exists():

    @app.get("/", response_class=HTMLResponse)
    def _placeholder() -> HTMLResponse:
        return HTMLResponse(
            "<h1>eKYC demo backend</h1>"
            "<p>Run the frontend dev server on :5173, or build it with "
            "<code>npm run build</code> into ../frontend/dist and restart.</p>"
        )

else:

    class ImmutableStatic(StaticFiles):
        def file_response(self, *args, **kwargs):
            response = super().file_response(*args, **kwargs)
            response.headers.setdefault(
                "Cache-Control", f"public, max-age={IMMUTABLE_MAX_AGE}, immutable"
            )
            return response

    app.mount(
        f"{SITE_BASE}/assets",
        ImmutableStatic(directory=DIST_DIR / "assets"),
        name="assets",
    )

    @app.get("/", include_in_schema=False)
    def root() -> FileResponse:
        return FileResponse(
            DIST_DIR / "index.html",
            headers={"Cache-Control": "no-cache"},
        )

    @app.get(SITE_BASE, include_in_schema=False)
    def site_root() -> FileResponse:
        return FileResponse(
            DIST_DIR / "index.html",
            headers={"Cache-Control": "no-cache"},
        )

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str) -> FileResponse:
        if full_path:
            candidate = (DIST_DIR / full_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(DIST_DIR):
                return FileResponse(
                    candidate,
                    headers={"Cache-Control": _cache_for(full_path)},
                )

        return FileResponse(
            DIST_DIR / "index.html",
            headers={"Cache-Control": "no-cache"},
        )
