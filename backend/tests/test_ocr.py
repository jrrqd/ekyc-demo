import json

import pytest
from fastapi.testclient import TestClient

from tiny_jpeg import data_url


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "ocr.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("MINIMAX_API_KEY", "sk-test")
    monkeypatch.setenv("MINIMAX_API_HOST", "https://api.minimax.io")
    monkeypatch.setenv("OCR_RATE_PER_MIN", "100")

    import importlib
    import app.main as main
    import app.ocr as ocr

    importlib.reload(ocr)
    importlib.reload(main)
    return TestClient(main.app)


def test_ocr_missing_key_returns_503(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "nokey.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("MINIMAX_API_KEY", "")
    monkeypatch.setenv("OCR_RATE_PER_MIN", "100")

    import importlib
    import app.main as main

    importlib.reload(main)
    c = TestClient(main.app)
    r = c.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 503


def test_ocr_success_mocked(client, monkeypatch):
    payload = {
        "nik": "3273015708900002",
        "nama": "SITI RAHAYU",
        "tempat_lahir": "BANDUNG",
        "tanggal_lahir": "17-08-1990",
        "jenis_kelamin": "PEREMPUAN",
        "alamat": "JL MERDEKA",
        "rt_rw": "003/005",
        "kel_desa": "CITARUM",
        "kecamatan": "BANDUNG WETAN",
        "agama": "ISLAM",
        "status_perkawinan": "BELUM KAWIN",
        "pekerjaan": "KARYAWAN",
        "kewarganegaraan": "WNI",
        "berlaku_hingga": "SEUMUR HIDUP",
        "provinsi": "JAWA BARAT",
        "kota": "BANDUNG",
    }

    import app.ocr as ocr_mod

    monkeypatch.setattr(
        ocr_mod, "call_minimax_vlm", lambda *a, **k: json.dumps(payload)
    )

    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 200
    body = r.json()
    assert body["fields"]["nik"] == "3273015708900002"
    assert body["docType"] == "ktp"
    assert body["warnings"] == []


def test_ocr_rejects_bad_doc_type(client):
    r = client.post("/api/ocr", json={"docType": "passport", "image": data_url()})
    assert r.status_code == 422


def test_ocr_extract_json_helper():
    from app.ocr import extract_json_object

    assert extract_json_object('{"a":1}') == {"a": 1}
    assert extract_json_object('```json\n{"a": 2}\n```') == {"a": 2}
    assert extract_json_object('Here you go:\n{"a": 3}\nThanks') == {"a": 3}


def test_ocr_malformed_model_output(client, monkeypatch):
    import app.ocr as ocr_mod

    monkeypatch.setattr(ocr_mod, "call_minimax_vlm", lambda *a, **k: "not json at all")
    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code in (422, 502)


def test_ocr_rate_limit(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "rl.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("MINIMAX_API_KEY", "sk-test")
    monkeypatch.setenv("OCR_RATE_PER_MIN", "1")

    import importlib
    import app.main as main
    import app.ocr as ocr_mod
    import app.rate_limit as rl

    importlib.reload(rl)
    importlib.reload(ocr_mod)
    importlib.reload(main)

    monkeypatch.setattr(
        ocr_mod, "call_minimax_vlm", lambda *a, **k: json.dumps({"nik": "1"})
    )
    c = TestClient(main.app)
    assert c.post("/api/ocr", json={"docType": "ktp", "image": data_url()}).status_code == 200
    assert c.post("/api/ocr", json={"docType": "ktp", "image": data_url()}).status_code == 429


def test_ocr_upstream_failure_returns_generic_502(client, monkeypatch, caplog):
    import logging

    import app.ocr as ocr_mod

    def boom(*_a, **_k):
        raise RuntimeError("ocr empty reply")

    monkeypatch.setattr(ocr_mod, "call_minimax_vlm", boom)
    with caplog.at_level(logging.WARNING, logger="liveness.ocr"):
        r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 502
    body = r.text
    assert "MiniMax" not in body and "minimax" not in body.lower()
    assert r.json()["detail"] == "ocr_unavailable"
    assert "MiniMax" not in caplog.text and "minimax" not in caplog.text.lower()


def test_ocr_timeout_returns_504(client, monkeypatch):
    import app.ocr as ocr_mod

    def boom(*_a, **_k):
        raise ocr_mod.OcrTimeoutError("ocr timeout")

    monkeypatch.setattr(ocr_mod, "call_minimax_vlm", boom)
    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 504
    assert r.json()["detail"] == "ocr_timeout"
    assert "MiniMax" not in r.text


def test_ocr_retries_empty_then_succeeds(monkeypatch):
    import app.ocr as ocr_mod

    calls = {"n": 0}

    def fake_once(*_a, **_k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("ocr empty reply")
        return json.dumps({"nik": "3273015708900002", "nama": "A", "tanggal_lahir": "01-01-1990"})

    monkeypatch.setattr(ocr_mod, "_call_vlm_once", fake_once)
    content = ocr_mod.call_minimax_vlm("prompt", data_url())
    assert calls["n"] == 2
    assert "3273015708900002" in content


def test_ocr_read_timeout_is_retryable(monkeypatch):
    """A bare TimeoutError from resp.read must become OcrTimeoutError, not a 500."""
    monkeypatch.setenv("MINIMAX_API_KEY", "sk-test")
    import app.ocr as ocr_mod

    class FakeResp:
        def read(self):
            raise TimeoutError("timed out")

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

    monkeypatch.setattr(
        ocr_mod.urllib.request,
        "urlopen",
        lambda *_a, **_k: FakeResp(),
    )
    with pytest.raises(ocr_mod.OcrTimeoutError):
        ocr_mod._call_vlm_once("prompt", data_url(), timeout_s=1.0, attempt=1)
