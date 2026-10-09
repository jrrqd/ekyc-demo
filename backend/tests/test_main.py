import json
import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "test.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    import importlib
    import app.main as main
    importlib.reload(main)
    return TestClient(main.app)


@pytest.fixture
def served(monkeypatch, tmp_path):
    """A TestClient serving a real dist/ tree under the /liveness base."""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>shell</html>")
    (dist / "liveness" / "wasm").mkdir(parents=True)
    (dist / "liveness" / "wasm" / "model.task").write_bytes(b"\x00\x01")
    (dist / "liveness" / "wasm" / "bundle.mjs").write_text("export {};")
    (dist / "assets" / "index-abc.js").write_text("console.log(1)")

    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "served.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(dist))
    monkeypatch.setenv("LIVENESS_BASE", "/liveness")
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))

    import importlib
    import app.main as main
    importlib.reload(main)
    return TestClient(main.app)


def payload(**overrides):
    base = {
        "sessionId": "s_test_1",
        "durationS": 15,
        "startedAtIso": "2026-01-01T00:00:00Z",
        "endedAtIso": "2026-01-01T00:00:15Z",
        "score": 0.85,
        "verdict": "genuine",
        "signals": {
            "blink": {
                "kind": "blink",
                "status": "pass",
                "weight": 0.2,
                "observed": 1,
                "required": 1,
            },
        },
        "pad": [
            {"kind": "flat_texture", "fired": False, "metric": 200.0, "threshold": 60.0},
        ],
        "challenges": [
            {"prompt": "turn left", "issuedAtMs": 100, "satisfied": True},
        ],
    }
    base.update(overrides)
    return base


def test_create_and_get_session(client):
    r = client.post("/api/sessions", json=payload())
    assert r.status_code == 201

    r = client.get("/api/sessions/s_test_1")
    assert r.status_code == 200
    body = r.json()
    assert body["score"] == 0.85
    assert body["verdict"] == "genuine"
    assert body["signals"]["blink"]["status"] == "pass"
    assert body["challenges"][0]["satisfied"] is True


def test_post_is_idempotent_on_session_id(client):
    assert client.post("/api/sessions", json=payload()).status_code == 201
    r = client.post("/api/sessions", json=payload(score=0.2, verdict="fail"))
    assert r.status_code == 201
    assert client.get("/api/sessions/s_test_1").json()["score"] == 0.2


def test_provenance_round_trips(client):
    prov = {"blink": {"label": "Blink detection", "source": "blendshapes",
                      "method": "EAR", "weight": 0.2}}
    client.post("/api/sessions", json=payload(provenance=prov))
    assert client.get("/api/sessions/s_test_1").json()["provenance"] == prov


def test_missing_session_404(client):
    assert client.get("/api/sessions/s_nope").status_code == 404


def test_health(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_rejects_empty_session_id(client):
    assert client.post("/api/sessions", json=payload(sessionId="")).status_code == 422


def test_rejects_out_of_range_score(client):
    assert client.post("/api/sessions", json=payload(score=4.2)).status_code == 422
    assert client.post("/api/sessions", json=payload(score=-1)).status_code == 422


def test_rejects_absurd_duration(client):
    assert client.post("/api/sessions", json=payload(durationS=99_999)).status_code == 422


def test_rejects_unbounded_lists(client):
    """The endpoint is unauthenticated, so list sizes must be capped."""
    many_pad = [
        {"kind": "flat_texture", "fired": False, "metric": 1.0, "threshold": 1.0}
    ] * 64
    assert client.post("/api/sessions", json=payload(pad=many_pad)).status_code == 422


def test_rejects_oversized_string_fields(client):
    assert client.post("/api/sessions", json=payload(sessionId="x" * 500)).status_code == 422


def test_unknown_verdict_is_normalised_to_fail(client):
    """A client sending a bogus verdict must not be able to write it through."""
    client.post("/api/sessions", json=payload(verdict="totally-genuine"))
    assert client.get("/api/sessions/s_test_1").json()["verdict"] == "fail"


def test_security_headers_off_by_default(client):
    """Behind nginx we must NOT add a second CSP: browsers enforce the
    intersection, and nginx's + ours collapses script-src to 'self', which
    blocks WASM and breaks the MediaPipe detector."""
    r = client.get("/health")
    assert "Content-Security-Policy" not in r.headers


def test_security_headers_when_explicitly_enabled(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "sec.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_SECURITY_HEADERS", "1")

    import importlib
    import app.main as main
    importlib.reload(main)
    c = TestClient(main.app)

    r = c.get("/health")
    csp = r.headers["Content-Security-Policy"]
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert "default-src 'self'" in csp
    # Both tokens must be present or MediaPipe fails to compile its wasm.
    assert "'wasm-unsafe-eval'" in csp
    assert "'unsafe-eval'" in csp
    # form-action 'none' would block nothing we do, but 'self' keeps parity
    # with the nginx policy so an intersection cannot silently break us.
    assert "form-action 'self'" in csp


def test_spa_path_traversal_is_blocked(served, tmp_path):
    """A ../ request must not escape the build directory."""
    secret = tmp_path / "secret.txt"
    secret.write_text("do not serve me")

    for attempt in (
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/..%2Fsecret.txt",
        "/liveness/../../secret.txt",
        "/a/../../secret.txt",
    ):
        assert "do not serve me" not in served.get(attempt).text, attempt


def test_spa_falls_back_to_shell(served):
    # Unknown client route returns the SPA shell, not a 404.
    assert "shell" in served.get("/s/s_abc123").text
    assert "shell" in served.get("/liveness/s/s_abc123").text
    # The site base itself serves the shell.
    assert "shell" in served.get("/liveness/").text


def test_cache_policy(served):
    """15 MB of vendor assets must be cacheable; the shell must not be."""
    for path in (
        "/liveness/assets/index-abc.js",
        "/liveness/wasm/model.task",
        "/liveness/wasm/bundle.mjs",
    ):
        r = served.get(path)
        assert r.status_code == 200, path
        assert "immutable" in r.headers.get("Cache-Control", ""), path

    for path in ("/", "/liveness/", "/liveness/index.html", "/s/s_abc"):
        assert "no-cache" in served.get(path).headers.get("Cache-Control", ""), path


def test_site_base_env_is_respected(monkeypatch, tmp_path):
    """Setting LIVENESS_BASE='' serves the bundle from the site root."""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>shell</html>")
    (dist / "assets" / "index-abc.js").write_text("console.log(1)")
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "b.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(dist))
    monkeypatch.setenv("LIVENESS_BASE", "")

    import importlib
    import app.main as main
    importlib.reload(main)
    c = TestClient(main.app)

    r = c.get("/assets/index-abc.js")
    assert r.status_code == 200
    assert "immutable" in r.headers.get("Cache-Control", "")


def test_existing_database_is_migrated(tmp_path, monkeypatch):
    """A DB created by an older release must gain new columns.

    CREATE TABLE IF NOT EXISTS never alters an existing table, so without an
    explicit migration a new column is absent at runtime and every write fails
    with "table sessions has no column named ...".
    """
    db_path = tmp_path / "legacy.db"

    # Simulate the pre-migration schema.
    import sqlite3

    con = sqlite3.connect(db_path)
    con.execute(
        """
        CREATE TABLE sessions (
            session_id TEXT PRIMARY KEY,
            duration_s INTEGER NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT NOT NULL,
            score REAL NOT NULL,
            verdict TEXT NOT NULL,
            signals_json TEXT NOT NULL,
            pad_json TEXT NOT NULL,
            challenges_json TEXT NOT NULL,
            created_at REAL NOT NULL
        )
        """
    )
    con.execute(
        "INSERT INTO sessions VALUES ('s_legacy', 15, 'a', 'b', 0.5, 'genuine', '{}', '[]', '[]', 1.0)"
    )
    con.commit()
    con.close()

    monkeypatch.setenv("LIVENESS_DB", str(db_path))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))

    import importlib
    import app.main as main
    importlib.reload(main)

    c = TestClient(main.app)
    # The pre-existing row survives, and a new write now succeeds.
    assert c.get("/api/sessions/s_legacy").status_code == 200
    r = c.post("/api/sessions", json=payload(sessionId="s_after_migration"))
    assert r.status_code == 201


def test_passed_at_ms_survives_the_round_trip(client):
    """The results timeline reads passedAtMs.

    Pydantic silently drops fields it does not declare, so if this regresses the
    timeline renders empty for every real result with no error anywhere.
    """
    client.post(
        "/api/sessions",
        json=payload(
            signals={
                "blink": {
                    "kind": "blink",
                    "status": "pass",
                    "weight": 0.2,
                    "observed": 1,
                    "required": 1,
                    "passedAtMs": 3200,
                },
            }
        ),
    )
    body = client.get("/api/sessions/s_test_1").json()
    assert body["signals"]["blink"]["passedAtMs"] == 3200


def test_passed_at_ms_is_optional(client):
    r = client.post("/api/sessions", json=payload())
    assert r.status_code == 201


def test_passed_at_ms_out_of_range_rejected(client):
    bad = {
        "blink": {
            "kind": "blink",
            "status": "pass",
            "weight": 0.2,
            "observed": 1,
            "required": 1,
            "passedAtMs": -5,
        },
    }
    assert client.post("/api/sessions", json=payload(signals=bad)).status_code == 422
