"""Liveness demo backend.

Stores one JSON result blob per session in SQLite and serves the built SPA.
All inference happens in the browser; this service never sees video or images.
"""

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).parent.resolve()
DB_FILE = os.environ.get("LIVENESS_DB", str(BASE / "liveness.db"))
DIST_DIR = Path(os.environ.get("LIVENESS_DIST", BASE.parent / "frontend" / "dist")).resolve()

# Must match `base` in frontend/vite.config.ts. The built index.html references
# its bundle and wasm under this prefix.
SITE_BASE = os.environ.get("LIVENESS_BASE", "/liveness").rstrip("/")

# Paths that are content-hashed or never change (MediaPipe wasm + the .task
# model), so they can be cached for a year. Matched against the on-disk path
# relative to DIST_DIR, since the site is served under a base path.
IMMUTABLE_DIRS = ("assets", f"{SITE_BASE.lstrip('/')}/wasm")
IMMUTABLE_MAX_AGE = 31_536_000

VERDICTS = ("genuine", "review", "spoof", "fail")


# --------------------------------------------------------------------------
# Storage
# --------------------------------------------------------------------------
def init_db() -> None:
    Path(DB_FILE).parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_FILE) as con:
        # WAL lets readers proceed during a write. Matters once the demo gets
        # concurrent traffic.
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


# Columns added after the first release, as (name, DDL type). Applied
# idempotently so an existing database keeps working across deploys.
# CREATE TABLE IF NOT EXISTS never alters a table that already exists, so
# without this a new column is simply absent at runtime and writes fail with
# "table sessions has no column named ...".
MIGRATIONS: tuple[tuple[str, str], ...] = (
    ("provenance_json", "TEXT"),
)


def _migrate(con: sqlite3.Connection) -> None:
    # PRAGMA returns (cid, name, type, notnull, dflt_value, pk) tuples.
    existing = {row[1] for row in con.execute("PRAGMA table_info(sessions)")}
    for column, ddl in MIGRATIONS:
        if column not in existing:
            con.execute(f"ALTER TABLE sessions ADD COLUMN {column} {ddl}")


@contextmanager
def db() -> Iterator[sqlite3.Connection]:
    con = sqlite3.connect(DB_FILE, timeout=10)
    con.row_factory = sqlite3.Row
    try:
        yield con
    finally:
        con.close()


# --------------------------------------------------------------------------
# Request models
#
# Bounds are deliberate: this endpoint is unauthenticated, so an unbounded
# list or dict would let one client write arbitrary JSON into the database.
# --------------------------------------------------------------------------
class SignalResult(BaseModel):
    kind: str = Field(..., max_length=32)
    status: str = Field(..., max_length=16)
    weight: float = Field(..., ge=0, le=1)
    observed: int = Field(..., ge=0, le=1000)
    required: int = Field(..., ge=0, le=1000)
    # When the signal first passed, ms since session start. Drives the results
    # timeline. Pydantic drops undeclared fields, so this must stay in the model
    # or the timeline renders empty.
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

    def normalized_verdict(self) -> str:
        return self.verdict if self.verdict in VERDICTS else "fail"


# --------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------
app = FastAPI(title="Liveness Demo", docs_url=None, redoc_url=None)
init_db()

# Security headers are OFF by default because this service normally sits behind
# a reverse proxy that already sets them.
#
# Do NOT just turn them on behind nginx: browsers enforce the *intersection* of
# every CSP they receive. nginx sends
#     script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:
# while the stricter policy here sends
#     script-src 'self' 'wasm-unsafe-eval'
# and the intersection collapses to script-src 'self', which blocks WebAssembly
# compilation and makes MediaPipe fail with "detector failed to load".
#
# Set LIVENESS_SECURITY_HEADERS=1 only when FastAPI is exposed directly, or when
# the proxy does not send its own CSP.
SECURITY_HEADERS_ENABLED = os.environ.get("LIVENESS_SECURITY_HEADERS", "0") == "1"

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'self'; "
        # 'unsafe-eval' as well as 'wasm-unsafe-eval': some MediaPipe paths still
        # use eval, and a missing token here is what breaks the detector.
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


@app.post("/api/sessions", status_code=201)
def create_session(p: SessionPayload) -> dict[str, str]:
    with db() as con:
        con.execute(
            """
            INSERT OR REPLACE INTO sessions
            (session_id, duration_s, started_at, ended_at, score, verdict,
             signals_json, pad_json, challenges_json, provenance_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    return out


# --------------------------------------------------------------------------
# Static SPA
# --------------------------------------------------------------------------
def _cache_for(relative_path: str) -> str:
    """Immutable for hashed/vendor assets, no-cache for the SPA shell."""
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
            "<h1>Liveness demo backend</h1>"
            "<p>Run the frontend dev server on :5173, or build it with "
            "<code>npm run build</code> into ../frontend/dist and restart.</p>"
        )

else:

    class ImmutableStatic(StaticFiles):
        """StaticFiles that marks content-hashed bundles as immutable.

        The default mount sends no Cache-Control at all, so every visit
        re-downloads the JS bundle.
        """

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
        """Serve a static file, or fall through to the SPA shell.

        The path is resolved and checked against DIST_DIR before use. Without
        that check, a request for `../../etc/passwd` would read outside the
        build directory.
        """
        if full_path:
            # Resolve against DIST_DIR and confirm containment.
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