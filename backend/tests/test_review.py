import pytest
from fastapi.testclient import TestClient

from tiny_jpeg import data_url


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "review.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("REVIEWER_PASSCODE", "secret-pass")
    monkeypatch.setenv("REVIEW_SECRET", "unit-test-secret")
    monkeypatch.setenv("CASE_RATE_PER_MIN", "100")
    monkeypatch.setenv("LOGIN_RATE_PER_MIN", "100")

    import importlib
    import app.main as main
    import app.auth as auth
    import app.cases as cases
    import app.media as media

    importlib.reload(auth)
    importlib.reload(media)
    importlib.reload(cases)
    importlib.reload(main)
    return TestClient(main.app)


def case_payload(**overrides):
    base = {
        "docType": "ktp",
        "automatedDecision": "approved",
        "matchScore": 0.72,
        "livenessVerdict": "genuine",
        "livenessScore": 0.9,
        "document": {"nama": "SITI RAHAYU", "nik": "3273015708900002"},
        "signals": {},
        "pad": [],
        "challenges": [],
        "session": {"durationS": 15},
        "images": {
            "id_full": data_url(),
            "id_portrait": data_url(),
            "selfie_0": data_url(),
            "selfie_1": data_url(),
        },
    }
    base.update(overrides)
    return base


def login(client: TestClient, name: str = "Ada") -> None:
    r = client.post(
        "/api/review/login",
        json={"displayName": name, "passcode": "secret-pass"},
    )
    assert r.status_code == 200, r.text


def test_create_case_and_visitor_fetch(client):
    r = client.post("/api/cases", json=case_payload())
    assert r.status_code == 201, r.text
    body = r.json()
    assert "caseId" in body and "token" in body

    got = client.get(f"/api/cases/by-token/{body['token']}")
    assert got.status_code == 200
    case = got.json()
    assert case["status"] == "pending_review"
    assert len(case["tasks"]) == 2
    assert "id_full.jpg" in case["media"]


def test_visitor_media_requires_token(client):
    created = client.post("/api/cases", json=case_payload()).json()
    case_id = created["caseId"]
    token = created["token"]

    assert client.get(f"/api/cases/{case_id}/media/id_full.jpg").status_code == 403
    ok = client.get(f"/api/cases/{case_id}/media/id_full.jpg?token={token}")
    assert ok.status_code == 200
    assert ok.headers.get("Cache-Control") == "no-store"


def test_visitor_delete_now(client):
    created = client.post("/api/cases", json=case_payload()).json()
    token = created["token"]
    assert client.delete(f"/api/cases/by-token/{token}").status_code == 200
    case = client.get(f"/api/cases/by-token/{token}").json()
    assert case["mediaDeleted"] is True
    assert case["media"] == []
    assert case["document"] is None


def test_reviewer_queue_and_decide(client):
    created = client.post("/api/cases", json=case_payload()).json()
    login(client)

    queue = client.get("/api/review/queue?status=pending")
    assert queue.status_code == 200
    items = queue.json()["items"]
    assert len(items) >= 2
    assert items[0]["caseId"] == created["caseId"]

    detail = client.get(f"/api/review/cases/{created['caseId']}")
    assert detail.status_code == 200
    tasks = detail.json()["tasks"]

    for t in tasks:
        r = client.post(
            f"/api/review/tasks/{t['taskId']}/decision",
            json={"decision": "approved"},
        )
        assert r.status_code == 200, r.text

    final = client.get(f"/api/cases/by-token/{created['token']}").json()
    assert final["status"] == "verified"


def test_reject_requires_reason(client):
    created = client.post("/api/cases", json=case_payload()).json()
    login(client)
    task_id = client.get(f"/api/review/cases/{created['caseId']}").json()["tasks"][0]["taskId"]
    r = client.post(
        f"/api/review/tasks/{task_id}/decision",
        json={"decision": "rejected"},
    )
    assert r.status_code == 422


def test_login_rejects_bad_passcode(client):
    r = client.post(
        "/api/review/login",
        json={"displayName": "Ada", "passcode": "wrong"},
    )
    assert r.status_code == 401
    assert client.get("/api/review/queue").status_code == 401


def test_auth_cookie_helpers():
    from app import auth

    cookie = auth.mint_cookie("Ada", now=1_000_000)
    assert auth.read_cookie(cookie, now=1_000_001) == "Ada"
    assert auth.read_cookie(cookie, now=1_000_000 + auth.COOKIE_TTL_S + 1) is None
    assert auth.read_cookie("tampered") is None
