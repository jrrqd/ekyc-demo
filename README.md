# eKYC Demo (ID OCR, On-Device Liveness, PAD & Human Review)

Mobile-first identity verification demo built for markets without a live authoritative national register: upload an Indonesian KTP or Philippine PhilSys ID, run self-hosted local OCR (no LLM, no external API), perform on-device face matching and active liveness/PAD, then route cases to a dual-task human review console.

**Live demo:** https://radr.nxtdev.xyz/liveness/

> Demo only. Not a regulated KYC product. Face recognition weights (`immich-app/buffalo_s`) are for research and demo use.

## Architecture

```
Browser (React 19 + TS + Vite)
 ├── Upload ID + client blur/glare gate
 ├── Card portrait embedding (MediaPipe FaceLandmarker + ONNX MobileFaceNet 112x112)
 ├── Masked oval active liveness & PAD (blink, head pose, gaze, mouth)
 └── Cosine face matching (ID portrait vs live selfies + 5s confirm-with-face)
        │
        ▼ HTTPS (nginx + strict CSP)
Backend (FastAPI + SQLite WAL)
 ├── POST /api/ocr       → local Tesseract 5 (ind+eng) over stdin (never hits disk)
 │                         + deterministic KTP/PhilSys parsers & NIK typo repair
 ├── POST /api/cases     → stores masked metadata + 7-day media outside web root
 ├── /liveness/case/:tok → visitor status page (SHA-256 hashed token) + Delete Now
 └── /liveness/review    → dual-task reviewer console (Liveness + Card matching)
                           with constant-time passcode auth, HttpOnly HMAC cookies,
                           and immutable audit log
```

## What it demonstrates

1. **Zero-LLM, zero-vendor OCR:** Local Tesseract 5 (`ind+eng`) piped over `stdin` so ID images never touch disk, paired with deterministic KTP and PhilSys parsers plus NIK arithmetic validation (province/city/district + `DDMMYY` with `+40` day offset for women).
2. **On-device biometrics & PAD:** MediaPipe FaceLandmarker (vendored WASM) and single-threaded `onnxruntime-web` MobileFaceNet run entirely in the browser.
3. **Human-in-the-loop governance:** Automated decisions (`approved`, `review`, `rejected`) are advisory only; every case generates two manual tasks (`Liveness check` and `Card matching`) backed by an audit log.
4. **Privacy & retention controls:** 7-day media auto-purge synced to SQLite (`media_deleted`), bounded per-IP rate limiting, strict CSP headers, and instant visitor self-deletion.
5. **Interactive domain brief:** Built-in 5-slide presentation on the landing page covering *Manual eKYC Without a Single Source of Truth* (KTP forensics, fraud vectors, and ASEAN/EU compliance).

## Stack

- **Frontend:** React 19, TypeScript, Vite, MediaPipe FaceLandmarker (vendored WASM), `onnxruntime-web` MobileFaceNet
- **Backend:** FastAPI, SQLite (WAL mode), Tesseract 5 (`ind+eng`), stdlib-only runtime (no external LLM/SDK)
- **Infra:** nginx reverse proxy + TLS + systemd on Ubuntu VPS

## Local dev

```bash
# Terminal 1 (frontend)
cd frontend && npm install && npm run dev

# Terminal 2 (backend — requires `tesseract` with `ind` and `eng` tessdata)
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # set REVIEWER_PASSCODE and REVIEW_SECRET
uvicorn app.main:app --reload --port 8000
```

- App: http://localhost:5173/liveness/
- Reviewer console: http://localhost:5173/liveness/review

## Tests

```bash
cd frontend && npx vitest run
cd backend  && python -m pytest
```

## Deploy

See `AGENTS.md` for the VPS rsync stage-and-swap flow, `/etc/liveness.env`, and CSP verification.

**Vercel** builds the SPA only. Local Tesseract OCR and case persistence require the VPS backend.
