# Liveness Detection Demo

A browser-side liveness + presentation-attack-detection demo. MediaPipe FaceLandmarker runs in the visitor's browser (Apache-2.0, no CDN runtime dependency), so the VPS only serves a small SPA and stores JSON results in SQLite.

> Demo only. This proves a live human is present. It performs no face matching, no identity verification, and no biometric enrollment. No images or video ever leave the browser.

## Stack
- React 19 + TS + Vite (frontend)
- `@mediapipe/tasks-vision` FaceLandmarker, vendored wasm (Apache-2.0)
- FastAPI + SQLite (backend, results page, no auth in v1)
- nginx + systemd for the VPS deploy (nginx terminates TLS, since `getUserMedia` requires https)

## What it does
- Pick a camera from all detected `videoinput` devices.
- Pick a session duration: 5s / 15s / 30s.
- Runs active liveness signals concurrently: blink (EAR), mouth (`jawOpen`), head pose (yaw/pitch), gaze (iris offset), plus randomized challenge prompts.
- Three-step flow: frame your face (oval guide turns teal), a 3-second "hold still" countdown, then the timed session with randomized challenges.
- Live capture HUD: a centered oval face guide that goes amber then teal as framing improves, a large top banner carrying the current instruction and challenge progress, a phase chip (Framing / Get ready / Recording), and live signal chips top-right with hover-to-reveal provenance.
- Heuristic PAD: flat texture, screen moire, hue drift, rigid framing, specular hotspot.
- Result JSON posted to `/api/sessions`; results page at `/s/{session_id}`.

## Honest limits
- Desktop Chrome/Edge/Firefox only. The multi-camera picker is intentionally not supported on iOS Safari.
- PAD is heuristic, not a trained anti-spoofing model. It catches flat printouts and naive screen replay, not high-quality masks or angled displays.
- Thresholds are demo-grade and need calibration against your own cameras and users.
- This is a demo, not a KYC product.
- Signal thresholds are uncalibrated against real cameras. The `probe1`/`s_deploy*` rows in the production DB are test data, not real sessions.

## Local dev
```bash
# Terminal 1
cd frontend && npm install && npm run dev

# Terminal 2
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Open http://localhost:5173/liveness/

## Tests
```bash
cd frontend && npx vitest run    # 44 tests
cd backend  && python -m pytest  # 18 tests
```

## Deploy

**VPS (full stack):** nginx proxies `/liveness/*` to a systemd-managed uvicorn
in `/var/www/liveness`. Build locally, rsync `frontend/dist/` and
`backend/app/`, then `systemctl restart liveness.service`. See the Deploy
section of `AGENTS.md` for exact commands and the nginx topology.

**Vercel (frontend only):** `vercel.json` at the repo root builds the SPA and serves `frontend/dist`. No backend is deployed there, so results are rendered but not persisted.

See `AGENTS.md` for the full architecture and conventions.