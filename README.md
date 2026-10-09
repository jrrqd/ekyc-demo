# eKYC Demo

Mobile-first identity verification demo: upload an Indonesian KTP or Philippine PhilSys ID, OCR via MiniMax, on-device face matching and liveness, then human-in-the-loop review.

> Demo only. Not a regulated KYC product. Face recognition weights are for research and demo use. Rotate any API key that was pasted into chat.

## What it does

1. Consent and document choice (KTP or PhilSys)
2. ID upload or phone camera capture, with blur and glare checks
3. OCR through a backend MiniMax proxy (`/v1/coding_plan/vlm`)
4. Editable field review with NIK / PCN validation
5. Masked oval face-frame liveness (MediaPipe in the browser)
6. T&C + confirm-with-face
7. Case submitted for manual review (liveness check + card matching tasks)
8. Visitor case page with live status and "Delete my data now"

Liveness-only mode remains available from the landing page.

## Stack

- React 19 + TypeScript + Vite
- MediaPipe FaceLandmarker (vendored wasm) + onnxruntime-web MobileFaceNet
- FastAPI + SQLite + on-disk case media (outside `public/`)
- nginx + systemd on the VPS

## Local dev

```bash
# Terminal 1
cd frontend && npm install && npm run dev

# Terminal 2
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # fill MINIMAX_API_KEY and REVIEWER_PASSCODE
uvicorn app.main:app --reload --port 8000
```

Open http://localhost:5173/liveness/

Reviewer console: http://localhost:5173/liveness/review

## Tests

```bash
cd frontend && npx vitest run    # 70 tests
cd backend  && python -m pytest  # 34 tests
```

## Deploy

See `AGENTS.md` for the VPS rsync stage-and-swap flow, `/etc/liveness.env`, and CSP verification.

**Vercel** still builds the SPA only. OCR and case persistence need the VPS backend.
