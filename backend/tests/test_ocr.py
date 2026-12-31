import pytest
from fastapi.testclient import TestClient

from tiny_jpeg import data_url

SAMPLE_KTP_TEXT = """
PROVINSI JAWA BARAT
KOTA BANDUNG
NIK : 3273015708900002
Nama : SITI RAHAYU
Tempat/Tgl Lahir : BANDUNG, 17-08-1990
Jenis Kelamin : PEREMPUAN    Gol. Darah : O
Alamat : JL MERDEKA NO 10
RT/RW : 003/005
Kel/Desa : CITARUM
Kecamatan : BANDUNG WETAN
Agama : ISLAM
Status Perkawinan : BELUM KAWIN
Pekerjaan : KARYAWAN SWASTA
Kewarganegaraan : WNI
Berlaku Hingga : SEUMUR HIDUP
"""

SAMPLE_PHILSYS_TEXT = """
REPUBLIC OF THE PHILIPPINES
Philippine Identification Card
1234-5678-9012-3456
Apelyido/Last Name
DELA CRUZ
Mga Pangalan/Given Names
JUAN
Gitnang Apelyido/Middle Name
SANTOS
Petsa ng Kapanganakan/Date of Birth
JANUARY 15, 1992
Sex: MALE
Blood Type: O+
Address: 123 RIZAL ST MANILA
Nationality: FILIPINO
Marital Status: SINGLE
"""


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "ocr.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("OCR_RATE_PER_MIN", "100")

    import importlib
    import app.main as main
    import app.ocr as ocr

    importlib.reload(ocr)
    importlib.reload(main)
    monkeypatch.setattr(ocr, "is_ocr_configured", lambda: True)
    monkeypatch.setattr(main, "is_ocr_configured", lambda: True)
    return TestClient(main.app)


def test_parse_ktp_fields():
    from app.ocr import parse_ktp_text

    fields = parse_ktp_text(SAMPLE_KTP_TEXT)
    assert fields["provinsi"] == "JAWA BARAT"
    assert fields["kota"] == "KOTA BANDUNG"
    assert fields["nik"] == "3273015708900002"
    assert fields["nama"] == "SITI RAHAYU"
    assert fields["tempat_lahir"] == "BANDUNG"
    assert fields["tanggal_lahir"] == "17-08-1990"
    assert fields["jenis_kelamin"] == "PEREMPUAN"
    assert fields["alamat"] == "JL MERDEKA NO 10"
    assert fields["rt_rw"] == "003/005"
    assert fields["kel_desa"] == "CITARUM"
    assert fields["kecamatan"] == "BANDUNG WETAN"
    assert fields["agama"] == "ISLAM"
    assert fields["status_perkawinan"] == "BELUM KAWIN"
    assert fields["pekerjaan"] == "KARYAWAN SWASTA"
    assert fields["kewarganegaraan"] == "WNI"
    assert fields["berlaku_hingga"] == "SEUMUR HIDUP"


def test_parse_ktp_fixes_nik_ocr_typos():
    from app.ocr import parse_ktp_text

    noisy = "NIK : 3273O157O89OOO02\nNama : BUDI\nTempat/Tgl Lahir : JAKARTA, 01/02/1988"
    fields = parse_ktp_text(noisy)
    assert fields["nik"] == "3273015708900002"
    assert fields["tanggal_lahir"] == "01-02-1988"


def test_parse_philsys_fields():
    from app.ocr import parse_philsys_text

    fields = parse_philsys_text(SAMPLE_PHILSYS_TEXT)
    assert fields["pcn"] == "1234-5678-9012-3456"
    assert fields["full_name"] == "JUAN SANTOS DELA CRUZ"
    assert fields["date_of_birth"] == "1992-01-15"
    assert fields["sex"] == "MALE"
    assert fields["blood_type"] == "O+"
    assert fields["nationality"] == "FILIPINO"
    assert fields["marital_status"] == "SINGLE"


def test_ocr_missing_tesseract_returns_503(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "notess.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("OCR_RATE_PER_MIN", "100")

    import importlib
    import app.main as main

    importlib.reload(main)
    monkeypatch.setattr(main, "is_ocr_configured", lambda: False)
    c = TestClient(main.app)
    r = c.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 503


def test_ocr_success_mocked(client, monkeypatch):
    import app.ocr as ocr_mod

    monkeypatch.setattr(ocr_mod, "run_tesseract", lambda *_a, **_k: SAMPLE_KTP_TEXT)

    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 200
    body = r.json()
    assert body["fields"]["nik"] == "3273015708900002"
    assert body["docType"] == "ktp"
    assert body["warnings"] == []


def test_ocr_missing_required_fields_adds_warnings(client, monkeypatch):
    import app.ocr as ocr_mod

    monkeypatch.setattr(ocr_mod, "run_tesseract", lambda *_a, **_k: "blurry text")

    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 200
    assert set(r.json()["warnings"]) == {"missing:nik", "missing:nama", "missing:tanggal_lahir"}


def test_ocr_rejects_bad_doc_type(client):
    r = client.post("/api/ocr", json={"docType": "passport", "image": data_url()})
    assert r.status_code == 422


def test_ocr_rate_limit(monkeypatch, tmp_path):
    monkeypatch.setenv("LIVENESS_DB", str(tmp_path / "rl.db"))
    monkeypatch.setenv("LIVENESS_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("LIVENESS_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("OCR_RATE_PER_MIN", "1")

    import importlib
    import app.main as main
    import app.ocr as ocr_mod
    import app.rate_limit as rl

    importlib.reload(rl)
    importlib.reload(ocr_mod)
    importlib.reload(main)

    monkeypatch.setattr(main, "is_ocr_configured", lambda: True)
    monkeypatch.setattr(ocr_mod, "run_tesseract", lambda *_a, **_k: SAMPLE_KTP_TEXT)
    c = TestClient(main.app)
    assert c.post("/api/ocr", json={"docType": "ktp", "image": data_url()}).status_code == 200
    assert c.post("/api/ocr", json={"docType": "ktp", "image": data_url()}).status_code == 429


def test_ocr_failure_returns_502(client, monkeypatch):
    import app.ocr as ocr_mod

    def boom(*_a, **_k):
        raise RuntimeError("ocr failed")

    monkeypatch.setattr(ocr_mod, "run_tesseract", boom)
    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 502
    assert r.json()["detail"] == "ocr_unavailable"


def test_ocr_timeout_returns_504(client, monkeypatch):
    import app.ocr as ocr_mod

    def boom(*_a, **_k):
        raise ocr_mod.OcrTimeoutError("ocr timeout")

    monkeypatch.setattr(ocr_mod, "run_tesseract", boom)
    r = client.post("/api/ocr", json={"docType": "ktp", "image": data_url()})
    assert r.status_code == 504
    assert r.json()["detail"] == "ocr_timeout"
