"""Case + review-task helpers over sqlite3."""

from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import time
from typing import Any, Optional

from . import media as media_store

CASE_STATUSES = ("pending_review", "verified", "rejected", "deleted")
TASK_KINDS = ("liveness", "card_match")
TASK_STATUSES = ("pending", "approved", "rejected")


def new_case_id() -> str:
    return f"c_{secrets.token_hex(8)}"


def new_visitor_token() -> tuple[str, str]:
    """Return (raw_token, sha256_hex). Only the hash is stored."""
    raw = secrets.token_urlsafe(24)
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return raw, digest


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def init_case_tables(con: sqlite3.Connection) -> None:
    con.execute(
        """
        CREATE TABLE IF NOT EXISTS cases (
            case_id           TEXT PRIMARY KEY,
            token_hash        TEXT NOT NULL UNIQUE,
            created_at        REAL NOT NULL,
            status            TEXT NOT NULL,
            doc_type          TEXT,
            automated_decision TEXT,
            match_score       REAL,
            liveness_verdict  TEXT,
            liveness_score    REAL,
            document_json     TEXT,
            signals_json      TEXT,
            pad_json          TEXT,
            challenges_json   TEXT,
            session_json      TEXT,
            media_deleted     INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    con.execute(
        "CREATE INDEX IF NOT EXISTS cases_created_at ON cases(created_at)"
    )
    con.execute(
        "CREATE INDEX IF NOT EXISTS cases_status ON cases(status)"
    )
    con.execute(
        """
        CREATE TABLE IF NOT EXISTS review_tasks (
            task_id      TEXT PRIMARY KEY,
            case_id      TEXT NOT NULL,
            kind         TEXT NOT NULL,
            status       TEXT NOT NULL,
            decided_at   REAL,
            decided_by   TEXT,
            reason       TEXT,
            FOREIGN KEY (case_id) REFERENCES cases(case_id)
        )
        """
    )
    con.execute(
        "CREATE INDEX IF NOT EXISTS review_tasks_case ON review_tasks(case_id)"
    )
    con.execute(
        "CREATE INDEX IF NOT EXISTS review_tasks_status ON review_tasks(status)"
    )
    con.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_log (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            case_id    TEXT,
            task_id    TEXT,
            actor      TEXT NOT NULL,
            action     TEXT NOT NULL,
            detail     TEXT,
            created_at REAL NOT NULL
        )
        """
    )


def audit(
    con: sqlite3.Connection,
    *,
    actor: str,
    action: str,
    case_id: Optional[str] = None,
    task_id: Optional[str] = None,
    detail: Optional[str] = None,
) -> None:
    con.execute(
        """
        INSERT INTO audit_log (case_id, task_id, actor, action, detail, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (case_id, task_id, actor, action, detail, time.time()),
    )


def create_case(
    con: sqlite3.Connection,
    *,
    payload: dict[str, Any],
    images: dict[str, str],
) -> dict[str, str]:
    case_id = new_case_id()
    raw_token, token_hash = new_visitor_token()
    now = time.time()

    # Persist images first so a DB failure can still leave orphan media that
    # the retention purge will eventually clear.
    for name, data_url in images.items():
        if data_url:
            media_store.write_media(case_id, name, data_url)

    con.execute(
        """
        INSERT INTO cases (
            case_id, token_hash, created_at, status, doc_type,
            automated_decision, match_score, liveness_verdict, liveness_score,
            document_json, signals_json, pad_json, challenges_json, session_json,
            media_deleted
        ) VALUES (?, ?, ?, 'pending_review', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        """,
        (
            case_id,
            token_hash,
            now,
            payload.get("docType"),
            payload.get("automatedDecision"),
            payload.get("matchScore"),
            payload.get("livenessVerdict"),
            payload.get("livenessScore"),
            json.dumps(payload.get("document")),
            json.dumps(payload.get("signals")),
            json.dumps(payload.get("pad")),
            json.dumps(payload.get("challenges")),
            json.dumps(payload.get("session")),
        ),
    )

    for kind in TASK_KINDS:
        task_id = f"t_{secrets.token_hex(6)}"
        con.execute(
            """
            INSERT INTO review_tasks (task_id, case_id, kind, status)
            VALUES (?, ?, ?, 'pending')
            """,
            (task_id, case_id, kind),
        )

    audit(con, actor="visitor", action="case_created", case_id=case_id)
    con.commit()
    return {"caseId": case_id, "token": raw_token}


def _loads(value: Optional[str]) -> Any:
    if not value:
        return None
    return json.loads(value)


def row_to_case(row: sqlite3.Row, *, include_media: bool = True) -> dict[str, Any]:
    out: dict[str, Any] = {
        "caseId": row["case_id"],
        "createdAt": row["created_at"],
        "status": row["status"],
        "docType": row["doc_type"],
        "automatedDecision": row["automated_decision"],
        "matchScore": row["match_score"],
        "livenessVerdict": row["liveness_verdict"],
        "livenessScore": row["liveness_score"],
        "document": _loads(row["document_json"]),
        "signals": _loads(row["signals_json"]),
        "pad": _loads(row["pad_json"]),
        "challenges": _loads(row["challenges_json"]),
        "session": _loads(row["session_json"]),
        "mediaDeleted": bool(row["media_deleted"]),
    }
    if include_media and not row["media_deleted"]:
        out["media"] = media_store.list_media(row["case_id"])
    else:
        out["media"] = []
    return out


def get_case_by_token(con: sqlite3.Connection, raw_token: str) -> Optional[sqlite3.Row]:
    if len(raw_token) > 128 or len(raw_token) < 16:
        return None
    digest = hash_token(raw_token)
    return con.execute(
        "SELECT * FROM cases WHERE token_hash = ?", (digest,)
    ).fetchone()


def get_case(con: sqlite3.Connection, case_id: str) -> Optional[sqlite3.Row]:
    return con.execute(
        "SELECT * FROM cases WHERE case_id = ?", (case_id,)
    ).fetchone()


def list_tasks(con: sqlite3.Connection, case_id: str) -> list[dict[str, Any]]:
    rows = con.execute(
        "SELECT * FROM review_tasks WHERE case_id = ? ORDER BY kind",
        (case_id,),
    ).fetchall()
    return [
        {
            "taskId": r["task_id"],
            "caseId": r["case_id"],
            "kind": r["kind"],
            "status": r["status"],
            "decidedAt": r["decided_at"],
            "decidedBy": r["decided_by"],
            "reason": r["reason"],
        }
        for r in rows
    ]


def queue(
    con: sqlite3.Connection,
    *,
    status_filter: str = "pending",
    limit: int = 100,
) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 200))
    if status_filter == "pending":
        rows = con.execute(
            """
            SELECT c.*, t.task_id, t.kind AS task_kind, t.status AS task_status
            FROM review_tasks t
            JOIN cases c ON c.case_id = t.case_id
            WHERE t.status = 'pending' AND c.status = 'pending_review'
              AND c.media_deleted = 0
            ORDER BY c.created_at ASC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    elif status_filter == "decided":
        rows = con.execute(
            """
            SELECT c.*, t.task_id, t.kind AS task_kind, t.status AS task_status
            FROM review_tasks t
            JOIN cases c ON c.case_id = t.case_id
            WHERE t.status != 'pending'
            ORDER BY t.decided_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    else:
        rows = con.execute(
            """
            SELECT c.*, t.task_id, t.kind AS task_kind, t.status AS task_status
            FROM review_tasks t
            JOIN cases c ON c.case_id = t.case_id
            ORDER BY c.created_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()

    out: list[dict[str, Any]] = []
    for r in rows:
        doc = _loads(r["document_json"]) or {}
        name = doc.get("nama") or doc.get("full_name") or ""
        out.append(
            {
                "caseId": r["case_id"],
                "taskId": r["task_id"],
                "taskKind": r["task_kind"],
                "taskStatus": r["task_status"],
                "caseStatus": r["status"],
                "createdAt": r["created_at"],
                "docType": r["doc_type"],
                "automatedDecision": r["automated_decision"],
                "maskedName": _mask_name(str(name)) if name else None,
            }
        )
    return out


def _mask_name(name: str) -> str:
    parts = name.split()
    masked = []
    for p in parts:
        if len(p) <= 1:
            masked.append("*")
        else:
            masked.append(p[0] + "*" * (len(p) - 1))
    return " ".join(masked)


def decide_task(
    con: sqlite3.Connection,
    *,
    task_id: str,
    decision: str,
    actor: str,
    reason: Optional[str],
) -> dict[str, Any]:
    if decision not in ("approved", "rejected"):
        raise ValueError("decision must be approved or rejected")
    if decision == "rejected" and not (reason and reason.strip()):
        raise ValueError("reason required to reject")

    row = con.execute(
        "SELECT * FROM review_tasks WHERE task_id = ?", (task_id,)
    ).fetchone()
    if row is None:
        raise KeyError("task not found")

    now = time.time()
    con.execute(
        """
        UPDATE review_tasks
        SET status = ?, decided_at = ?, decided_by = ?, reason = ?
        WHERE task_id = ?
        """,
        (decision, now, actor, reason, task_id),
    )
    audit(
        con,
        actor=actor,
        action=f"task_{decision}",
        case_id=row["case_id"],
        task_id=task_id,
        detail=reason,
    )

    # Recompute case status from both tasks.
    tasks = list_tasks(con, row["case_id"])
    statuses = {t["kind"]: t["status"] for t in tasks}
    if any(s == "rejected" for s in statuses.values()):
        new_status = "rejected"
    elif all(s == "approved" for s in statuses.values()):
        new_status = "verified"
    else:
        new_status = "pending_review"

    con.execute(
        "UPDATE cases SET status = ? WHERE case_id = ?",
        (new_status, row["case_id"]),
    )
    if new_status != "pending_review":
        audit(
            con,
            actor=actor,
            action=f"case_{new_status}",
            case_id=row["case_id"],
        )
    con.commit()
    return {"caseId": row["case_id"], "status": new_status, "tasks": list_tasks(con, row["case_id"])}


def delete_case_data(
    con: sqlite3.Connection,
    *,
    case_id: str,
    actor: str,
) -> None:
    media_store.delete_case_media(case_id)
    con.execute(
        """
        UPDATE cases
        SET media_deleted = 1,
            document_json = NULL,
            session_json = NULL,
            status = CASE WHEN status = 'pending_review' THEN 'deleted' ELSE status END
        WHERE case_id = ?
        """,
        (case_id,),
    )
    audit(con, actor=actor, action="media_deleted", case_id=case_id)
    con.commit()


def mark_expired_media_deleted(
    con: sqlite3.Connection,
    *,
    now: Optional[float] = None,
) -> int:
    """Flag cases whose media retention window has elapsed.

    Disk purge removes folders by mtime; this keeps the DB queue consistent so
    reviewers never open a pending case whose images already 404.
    """
    cutoff = (now if now is not None else time.time()) - media_store.retention_days() * 86400
    cur = con.execute(
        """
        UPDATE cases
        SET media_deleted = 1,
            status = CASE WHEN status = 'pending_review' THEN 'deleted' ELSE status END
        WHERE media_deleted = 0 AND created_at < ?
        """,
        (cutoff,),
    )
    con.commit()
    return int(cur.rowcount or 0)


def list_audit(
    con: sqlite3.Connection,
    *,
    case_id: Optional[str] = None,
    limit: int = 100,
) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 200))
    if case_id:
        rows = con.execute(
            """
            SELECT * FROM audit_log WHERE case_id = ?
            ORDER BY created_at DESC LIMIT ?
            """,
            (case_id, limit),
        ).fetchall()
    else:
        rows = con.execute(
            "SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "caseId": r["case_id"],
            "taskId": r["task_id"],
            "actor": r["actor"],
            "action": r["action"],
            "detail": r["detail"],
            "createdAt": r["created_at"],
        }
        for r in rows
    ]
