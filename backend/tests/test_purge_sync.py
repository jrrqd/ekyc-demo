"""Disk media purge stays in sync with SQLite media_deleted."""

import time

import pytest
from fastapi.testclient import TestClient

from tiny_jpeg import data_url


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "purge.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("REVIEWER_PASSCODE", "secret-pass")
    monkeypatch.setenv("REVIEW_SECRET", "unit-test-secret")
    monkeypatch.setenv("CASE_RATE_PER_MIN", "100")
    monkeypatch.setenv("LOGIN_RATE_PER_MIN", "100")
    monkeypatch.setenv("MEDIA_RETENTION_DAYS", "7")

    import importlib
    import app.main as main
    import app.auth as auth
    import app.cases as cases
    import app.media as media

    importlib.reload(auth)
    importlib.reload(media)
    importlib.reload(cases)
    importlib.reload(main)
    return TestClient(main.app), main, cases, media


def test_mark_expired_media_deleted(client):
    tc, main, cases, media = client
    payload = {
        "docType": "ktp",
        "automatedDecision": "review",
        "matchScore": 0.4,
        "livenessVerdict": "genuine",
        "livenessScore": 0.9,
        "document": {"nama": "OLD CASE", "nik": "3273015708900002"},
        "signals": {},
        "pad": [],
        "challenges": [],
        "session": {},
        "images": {"id_full": data_url(), "selfie_0": data_url()},
    }
    created = tc.post("/api/cases", json=payload).json()
    case_id = created["caseId"]

    # Backdate the case so it is outside the retention window.
    old = time.time() - 8 * 86400
    with main.db() as con:
        con.execute("UPDATE cases SET created_at = ? WHERE case_id = ?", (old, case_id))
        con.commit()
        n = cases.mark_expired_media_deleted(con, now=time.time())
        assert n >= 1
        row = cases.get_case(con, case_id)
        assert row is not None
        assert row["media_deleted"] == 1
        assert row["status"] == "deleted"

    # Pending queue must no longer surface the purged case.
    login = tc.post(
        "/api/review/login",
        json={"displayName": "Ada", "passcode": "secret-pass"},
    )
    assert login.status_code == 200
    queue = tc.get("/api/review/queue?status=pending")
    assert queue.status_code == 200
    ids = {item["caseId"] for item in queue.json()["items"]}
    assert case_id not in ids
