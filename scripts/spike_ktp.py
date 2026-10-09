#!/usr/bin/env python3
"""Generate a specimen KTP JPEG and call MiniMax coding_plan/vlm."""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = ROOT / "backend" / ".env"
OUT = ROOT / "scripts" / "ktp_specimen.jpg"


def load_env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def make_specimen(dest: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    w, h = 1012, 638
    img = Image.new("RGB", (w, h), (150, 200, 230))
    d = ImageDraw.Draw(img)
    for y in range(h):
        c = int(150 + 60 * y / h)
        d.line([(0, y), (w, y)], fill=(c - 20, c + 20, 235))

    def font(size: int, bold: bool = False):
        names = (
            ["/System/Library/Fonts/Supplemental/Arial Bold.ttf"]
            if bold
            else ["/System/Library/Fonts/Supplemental/Arial.ttf",
                  "/System/Library/Fonts/Supplemental/Arial.ttf"]
        )
        for p in names:
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
        return ImageFont.load_default()

    d.text((w // 2, 30), "PROVINSI JAWA BARAT", font=font(30, True), fill="black", anchor="mm")
    d.text((w // 2, 66), "KOTA BANDUNG", font=font(28, True), fill="black", anchor="mm")
    d.text((40, 110), "NIK", font=font(30, True), fill="black")
    d.text((140, 110), ": 3273015708900002", font=font(32, True), fill="black")

    rows = [
        ("Nama", "SITI RAHAYU SPECIMEN"),
        ("Tempat/Tgl Lahir", "BANDUNG, 17-08-1990"),
        ("Jenis Kelamin", "PEREMPUAN      Gol. Darah : O"),
        ("Alamat", "JL. MERDEKA NO. 10"),
        ("    RT/RW", "003/005"),
        ("    Kel/Desa", "CITARUM"),
        ("    Kecamatan", "BANDUNG WETAN"),
        ("Agama", "ISLAM"),
        ("Status Perkawinan", "BELUM KAWIN"),
        ("Pekerjaan", "KARYAWAN SWASTA"),
        ("Kewarganegaraan", "WNI"),
        ("Berlaku Hingga", "SEUMUR HIDUP"),
    ]
    y = 165
    for k, v in rows:
        d.text((40, y), k, font=font(20), fill="black")
        d.text((250, y), ": " + v, font=font(20), fill="black")
        y += 34

    px, py, pw, ph = 760, 140, 210, 270
    d.rectangle([px, py, px + pw, py + ph], fill=(200, 40, 40))
    d.ellipse([px + 55, py + 40, px + 155, py + 160], fill=(230, 190, 160))
    d.rectangle([px + 35, py + 170, px + 175, py + ph], fill=(40, 40, 60))
    d.text((px + pw // 2, py + ph + 30), "KOTA BANDUNG", font=font(18), fill="black", anchor="mm")
    d.text((px + pw // 2, py + ph + 55), "01-02-2020", font=font(18), fill="black", anchor="mm")
    d.text(
        (w // 2, h - 20),
        "SPECIMEN - NOT A REAL DOCUMENT",
        font=font(16, True),
        fill=(120, 0, 0),
        anchor="mm",
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, quality=88)
    print(f"wrote {dest} ({dest.stat().st_size} bytes)")


def call_vlm(env: dict[str, str], image_path: Path) -> None:
    img_b64 = base64.b64encode(image_path.read_bytes()).decode()
    prompt = (
        "You are an OCR engine for Indonesian KTP cards. Return ONLY a JSON object with keys: "
        "nik, nama, tempat_lahir, tanggal_lahir (DD-MM-YYYY), jenis_kelamin, alamat, rt_rw, "
        "kel_desa, kecamatan, agama, status_perkawinan, pekerjaan, kewarganegaraan, "
        "berlaku_hingga, provinsi, kota. Use null for unreadable fields. No markdown."
    )
    host = env.get("MINIMAX_API_HOST", "https://api.minimax.io").rstrip("/")
    body = json.dumps(
        {"prompt": prompt, "image_url": f"data:image/jpeg;base64,{img_b64}"}
    ).encode()
    req = urllib.request.Request(
        f"{host}/v1/coding_plan/vlm",
        data=body,
        headers={
            "Authorization": f"Bearer {env['MINIMAX_API_KEY']}",
            "Content-Type": "application/json",
            "MM-API-Source": "ekyc-demo",
        },
        method="POST",
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as e:
        print(f"HTTP {e.code}: {e.read()[:800]!r}")
        sys.exit(1)
    elapsed = time.time() - t0
    data = json.loads(raw)
    print(f"status={status} elapsed={elapsed:.2f}s")
    print(json.dumps(data, indent=2, ensure_ascii=False)[:4000])


def main() -> None:
    if not ENV_FILE.exists():
        print(f"missing {ENV_FILE}", file=sys.stderr)
        sys.exit(1)
    env = load_env(ENV_FILE)
    if "MINIMAX_API_KEY" not in env:
        print("MINIMAX_API_KEY missing", file=sys.stderr)
        sys.exit(1)
    make_specimen(OUT)
    call_vlm(env, OUT)


if __name__ == "__main__":
    main()
