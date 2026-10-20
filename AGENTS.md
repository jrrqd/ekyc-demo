# AGENTS.md — eKYC Demo

Mobile-first eKYC journey demo built on the earlier browser-side liveness stack.
ID OCR goes through a MiniMax Token Plan proxy on the backend. Face matching and
liveness run in the browser (MediaPipe + onnxruntime-web MobileFaceNet). Every
completed eKYC session becomes a human-review case.

> **This is a demo, not a regulated KYC product.** Face model weights are research/demo
> only. The ID image is sent to MiniMax for OCR. Case images are stored on the VPS
> for up to 7 days for human review and can be deleted at any time.

---

## Quick orientation

```
ekyc-demo/
├── frontend/         React 19 + TS + Vite SPA. Liveness, face match, journey UI.
├── backend/          FastAPI + SQLite + case media. OCR proxy + review console API.
├── infra/            Unused. Docker+Caddy files kept as a reference only.
├── vercel.json       Vercel config: build the SPA and serve dist/.
├── README.md         User-facing README.
└── AGENTS.md         This file.
```

**Production is nginx + systemd, not Docker.** See "Deploy" below. `infra/` contains
Docker/Caddy files that were never used in production; do not run them against the
live box, the bind-mounted Caddyfile would replace the real one and take down the
co-tenant app.

---

## Architecture

### Hybrid inference
- **OCR**: `POST /api/ocr` → MiniMax `POST {MINIMAX_API_HOST}/v1/coding_plan/vlm` with a
  data-URL image. Key never reaches the browser. Stdlib `urllib` (no httpx needed on the VPS).
- **Face match**: onnxruntime-web + `face_recognizer.onnx` (immich buffalo_s MobileFaceNet)
  in the browser. Align to 112×112 from MediaPipe landmarks; cosine similarity.
- **Liveness**: existing MediaPipe pipeline, unchanged in spirit. Selfie crops are taken
  during the measured session for matching and review.
- **Human review**: every eKYC case creates two tasks (liveness + card matching). The
  automated decision is advisory. Final status is set by a reviewer.

### Data flow
```
ID photo ──► POST /api/ocr ──► MiniMax VLM ──► editable fields
ID photo ──► IMAGE landmarker + embedder (browser) ──► card embedding
selfie  ──► VIDEO landmarker + liveness + embedder ──► match score
                 │
                 └─► POST /api/cases (images + masked fields)
                        ├─ review_tasks: liveness, card_match
                        └─ visitor link /case/<token>
```

### Liveness verdicts (unchanged)
- `genuine` — all required signals passed AND PAD is clear.
- `review` — all required signals passed, exactly one PAD category fired.
- `spoof` — all required signals passed, two or more PAD categories fired.
- `fail` — at least one required signal or challenge failed.

### eKYC automated recommendation
- `approved` — document, match, liveness, and confirm all pass.
- `review` — borderline match, liveness review, edited fields, or OCR warnings.
- `rejected` — any hard failure.

### Env vars (backend)
- `MINIMAX_API_KEY`, `MINIMAX_API_HOST` (default `https://api.minimax.io`)
- `OCR_RATE_PER_MIN`, `CASE_RATE_PER_MIN`, `LOGIN_RATE_PER_MIN`
- `REVIEWER_PASSCODE`, `REVIEW_SECRET`
- `LIVENESS_MEDIA_DIR` (default `backend/data/media`), `MEDIA_RETENTION_DAYS` (7)
- Existing: `LIVENESS_DB`, `LIVENESS_DIST`, `LIVENESS_BASE`, `LIVENESS_SECURITY_HEADERS`

Local `.env` is loaded by `app/env.py` without overwriting already-set values.
Production uses `EnvironmentFile=/etc/liveness.env` on the systemd unit.

---

## Frontend

### File layout
```
frontend/src/
├── App.tsx                Top-level orchestrator: setup → capture → submit → result phases.
├── main.tsx               React mount.
├── styles.css             Single CSS file; CSS variables for theme.
├── types/index.ts         All shared types live here. Import from '../types'.
├── session/
│   ├── landmarker.ts      Lazy singleton MediaPipe FaceLandmarker. GPU delegate.
│   ├── camera.ts          enumerateDevices + getUserMedia, device-change listener.
│   ├── runtime.ts         Per-session state machine. createSessionRuntime(duration, t0).
│   └── constants.ts       DurationConfig (5s/15s/30s), signal weights, labels.
├── signals/               Pure functions only. Each module exports createXState, updateX, xSignal.
│   ├── blink.ts           EAR from eyeBlinkLeft/Right blendshapes. Counts open→closed→open cycles.
│   ├── mouth.ts           jawOpen > 0.45 sustained ≥ 300ms.
│   ├── headPose.ts        4×4 matrix → yaw/pitch/roll; threshold at ±25° yaw, ±20° pitch.
│   ├── gaze.ts            Iris offset from eye-corner midpoint, normalised by eye width.
│   ├── challenge.ts       Randomised prompt generation + per-frame satisfaction detection.
│   ├── framing.ts         Face box area + jitter EMA. Used for acquisition.
│   ├── ema.ts             EMASmoother helper class.
│   └── __tests__/         vitest fixtures. Pure functions only — no DOM mocking needed.
├── pad/
│   ├── pad.ts             PadReducer class: collects samples → produces PadFinding[].
│   └── roi.ts             faceBoundingBox, boxIoU, drawRoi, drawLandmarks (canvas).
├── ekyc/
│   ├── documents.ts       KTP + PhilSys field schemas, NIK/PCN validation, masking.
│   ├── decision.ts        decide() → approved / review / rejected, with a breakdown.
│   ├── confirm.ts         Pure rules for the 5s confirm capture. lastCrop,
│   │                      canAttemptMatch, fallbackConfirmed. Testable without a DOM.
│   ├── embedSelfies.ts    Awaitable crop→embedding helper used after CaptureView finishes.
│   ├── imagePrep.ts       Client-side conditioning: downscale, Laplacian blur, glare.
│   ├── ocr.ts             POST /api/ocr client. The MiniMax key never reaches here.
│   ├── cases.ts           POST /api/cases client + visitor token links.
│   ├── reviewApi.ts       Reviewer console client (credentials: include).
│   └── __tests__/         documents, decision, confirm, embedSelfies.
├── face/
│   ├── align.ts           5-point alignment to the 112×112 ArcFace template.
│   ├── embedder.ts        Lazy onnxruntime-web MobileFaceNet embedder.
│   ├── match.ts           Cosine similarity, MATCH_ACCEPT / MATCH_REVIEW bands.
│   └── __tests__/         align, match.
├── components/
│   ├── CameraPicker.tsx   enumerateDevices + label after permission grant.
│   ├── DurationSelect.tsx Dropdown for 5/15/30.
│   ├── CaptureView.tsx    Live HUD: video, landmark overlay, oval face-guide, signal chips (top right), instruction banner (top).
│   ├── ResultView.tsx     Results page (also used by /s/{id}).
│   ├── InfoTip.tsx        Hover popover. CSS-only, :hover + :focus-visible.
│   └── provenance.ts      PROVENANCE record: source / method / weight for every signal and PAD.
├── scripts/prebuild.mjs   Downloads wasm + model + copies from node_modules → public/liveness/wasm/.
├── public/liveness/wasm/  Auto-generated by prebuild. **Do not commit.**
└── package.json, tsconfig.json, vite.config.ts
```

### Conventions
- **Pure-function signal modules**. `updateX(state, inputs, nowMs) => state` (mutates in place, returns same ref). `xSignal(state, required) => SignalResult`. No React, no DOM, no global state. Testable in isolation with fixtures.
- **The MediaPipe bundle is loaded by URL, not bundled.** `session/landmarker.ts` does `import('/liveness/wasm/tasks-vision/vision_bundle.mjs')` with `/* @vite-ignore */` so Vite leaves the specifier alone. The bundle uses the UMD pattern `e.src = url; e.crossOrigin = "anonymous"` to load its sibling `vision_wasm_internal.js`, which in turn fetches the `.wasm`. Because everything is served from `/liveness/wasm/tasks-vision/`, the sibling-file fetches resolve correctly. **Do not import `@mediapipe/tasks-vision` directly from app code** — Vite's bundler will rewrite the import.meta.url inside the bundle to point at the bundled JS asset, breaking the sibling fetches.
- **App code must not import from `@mediapipe/tasks-vision` at all, types included.** `session/landmarker.ts` declares its own `Landmark`, `Category`, `FaceDetectionResult` and `FaceLandmarkerLike` types describing only the surface this app uses. This keeps the package out of the module graph (it is a build-time-only source for the vendored wasm), so the app compiles without it installed and nothing can accidentally pull the bundle back in. The package stays in `dependencies` because `prebuild.mjs` reads its wasm files out of `node_modules`.
- **Zero `any` outside tests.** `tsconfig.json` sets `noUnusedLocals` / `noUnusedParameters`, and the codebase holds a `0 \u0037grep -rn ": any" src/\u0027` bar. Use `unknown` in catch clauses (see `errorMessage()` in `CaptureView.tsx`, `describeError()` in `landmarker.ts`) and give domain values a real type (see `ChallengeResult` in `signals/challenge.ts`, which replaced a `kind: 'challenge' as any` cast).
- **Vendor wasm in `public/liveness/wasm/`** so no runtime CDN. `prebuild.mjs` runs before every build and dev (`prebuild` / `predev` scripts) and refreshes it from the `@mediapipe/tasks-vision` node_module plus a download of the face_landmarker.task model. **`.gitignore` excludes `frontend/public/liveness/wasm/`** — the file is regenerated, so the repo stays small.
- **`prebuild.mjs` prunes any wasm directory it does not manage.** `MANAGED_WASM_DIRS` is `models`, `tasks-vision`, `ort`; `pruneStaleWasmDirs()` deletes every other directory under `public/liveness/wasm/` before vendoring. Without it, leftovers from a reverted approach (a `face-api/` and a `tesseract/` tree, 12 MB) ship in `dist/` forever, because nothing ever cleaned them. If you add a fourth vendored directory, add it to `MANAGED_WASM_DIRS` or the next build will delete it.
- **`base: '/liveness/'` in `vite.config.ts`, and the wasm lives under `public/liveness/`.** These two must agree. Vite copies `public/<x>/` to `dist/<x>/` verbatim (it does *not* apply `base` to `public/` assets), so putting the wasm at `public/wasm/` while the page loads from `/liveness/` means the browser requests `/liveness/wasm/...` and gets a 404. `session/landmarker.ts` hardcodes `const BASE = '/liveness'` for the same reason. **If you change one, change both.**
- **State machine phases**: `idle → acquiring → running → done`. `App.tsx` owns the phase; `CaptureView` owns the per-frame loop. Runtime is created in `createSessionRuntime` and disposed when the component unmounts.
- **The API path comes from `import.meta.env.BASE_URL`, never a literal.** `session/api.ts` joins it with `/api/sessions`. A hardcoded `/api` breaks in production: the request escapes the `/liveness/` prefix, lands in nginx's `location /`, and is redirected to the `/simosnai` co-tenant app. Local dev hides this because the Vite proxy answers `/api`. `BASE` lives in `vite.config.ts` so the dev proxy and the runtime URL cannot drift.
- **App owns the camera stream; `CameraPicker` only hands one over.** `CameraPicker` must never call `stopStream` on a stream it already passed to `App`: clicking Start unmounts it, which would end the tracks while `CaptureView` is binding to that same stream, and the video renders black.
- **The capture loop must not depend on an unstable prop.** `CaptureView` copies `onComplete` into a ref and reads `onCompleteRef.current` inside the tick, then omits it from the effect deps. If `onComplete` stays in the deps, every App re-render tears down and rebuilds the RAF loop mid-session. Same rule for `CameraPicker`: it copies `value` / `onChange` / `onStream` into refs.
- **Per-frame work is bounded.** The face ROI is redrawn at most once per second (`PAD_ROI_INTERVAL_MS`), not every frame. Blendshape lookup avoids allocating a dictionary per frame. The landmark dots are drawn as one batched path, not 478 `arc()` calls. Keep it that way: anything in `runtime.tick()` runs 30-60x per second.
- **PAD spectrum uses a radix-2 FFT.** `pad/pad.ts` computes the row magnitude spectrum with an O(N log N) Cooley-Tukey transform, with the naive DFT retained only as a fallback for non-power-of-two lengths. `spectrumRatio` forces `cols` to 64 or 128 so the fast path always hits.
- **Single CSS file** (`styles.css`). Use CSS variables for theme. No CSS-in-JS, no Tailwind, no preprocessor.
- **Motion lives in the `Motion` block at the end of `styles.css`.** Two rules govern it. First, motion never carries meaning on its own: colour and dot state stay the source of truth, so every animation must end on the element's natural static state and the page must read correctly with animation stripped. Second, infinite loops are only for states that persist for seconds and mean something (acquiring face guide, pending signal dot, get-ready countdown). The framing state flickers frame to frame, so `.stable` / `.unsteady` are transition-only and must never loop, or the guide stutters. Animate only `opacity`, `transform`, `border-color`, `box-shadow` so the capture loop keeps its frame budget. `.capture-step` fades only, never transforms: a transform on an ancestor of the live video would promote it to a containing block. Stagger short fixed lists with `nth-child` rather than an inline index prop.
- **No emojis, no decorative comments**. Keep code style minimal.
- **Design language: light fintech, single accent, mobile-first.** Near-white surface (`--bg-base: #f4f7f7`), white cards, slate ink, one teal accent (`--accent: #0d9488`), radii 8/12/16/24. Phone-width shell (max ~440px) for the journey; reviewer console is desktop-first. Masked face frame (video visible only inside a solid oval). Prefer soft elevation over dark glass.
- **Anti-slop rules** (from the taste-skill brief): no em-dashes (`-`) in any user-visible string; no section-number eyebrows; no "Quietly in use at" / "Field notes" / locale strips; no scroll cues; one CTA per intent; one theme throughout; `prefers-reduced-motion` honored for any animation; corner-bracket marks and dot status indicators carry real semantic state. The full pre-flight checklist is in the source comment of `styles.css` (Section 14 of the design-taste-frontend skill).

### Things to know before editing
- **Blink blendshape semantics**: `eyeBlinkX` ranges 0 (open) → 1 (closed). `EAR_CLOSED_THRESHOLD = 0.70`, `EAR_OPEN_THRESHOLD = 0.30`. A blink is `open → close (>0.7) → open (<0.3)` with closed phase ≥ 60ms.
- **Head pose matrix decomposition** (MediaPipe `facialTransformationMatrixes[0].data` is a row-major 4×4):
  - `yaw = -atan2(-m20, m22)`, positive = turned right.
  - `pitch = asin(m21)`, positive = looked up.
  - `roll = -atan2(-m10, m11)`.
- **MediaPipe facial landmarks index 33, 263** are eye outer corners; **468, 473** are iris centres. Left/right are **unmirrored** (the user's left eye is on screen-right when mirrored). ROI drawing in `pad/roi.ts` accounts for the mirror.
- **Per-frame loop**: `requestAnimationFrame`; bail early if `video.currentTime` hasn't advanced (MediaPipe needs a fresh `nowMs` per frame).
- **EMA smoothing**: alpha = 0.4 for blendshapes (suppresses single-frame noise); alpha = 0.5 for framing area EMA.
- **PAD sampling** is decoupled: `padSampleEveryMs` per duration — 1500ms for 5s, 1200ms for 15s, 1000ms for 30s. ROI is a 96×96 grayscale crop of the face bounding box.
- **EMAs live on the per-session state object**, never as module-level singletons. `signals/framing.ts` and `signals/mouth.ts` keep their `EMASmoother` inside the `createXState()` factory so two consecutive sessions start fresh — the live capture UI depends on this (the face-guide colour would otherwise be stale).
- **Framing status** is exposed via `RunOutputs.framingStatus` (`'lost' | 'unsteady' | 'stable'`) and is derived from `updateFraming`'s `areaEMA` (`≥ 0.06`) and `jitterEMA` (`< 0.04`) thresholds. The face guide oval in `CaptureView.tsx` colours itself from this — `lost` is grey, `unsteady` is amber, `stable` is green.
- **Three capture phases: `acquiring` → `getready` → `running`.** `acquiring`: no usable face, nothing timed. `getready`: face acquired, a 3s "stay still" countdown runs. `running`: the measured session, and only now does the timer and challenge schedule start. The countdown is enforced, not advisory: if the face drifts out for more than `GET_READY_LOSE_GRACE_MS` (600ms) the user is sent back to `acquiring` and the countdown restarts. The phase chip in the HUD shows Framing / Get ready / Recording.
- **`beginSession(nowMs)` arms the measured session.** When the countdown ends, `runtime.beginSession(nowMs)` re-times the challenge schedule from that instant and resets every signal state, PAD accumulator, and IoU tracker. Without this, challenges would be spaced across *mount + countdown* instead of the session, and a blink during the countdown would count toward the score. Covered by `src/signals/__tests__/beginSession.test.ts`.
- **Abort writes nothing.** `finish()` only produces a verdict when `phaseRef.current === 'running'`. Aborting during acquisition or the get-ready countdown calls `onAbort` instead, so a failed attempt never lands in the results table.
- **GPU delegate with CPU fallback.** `session/landmarker.ts` tries `delegate: 'GPU'` first; if `FaceLandmarker.createFromOptions` throws (common on Firefox, some Chrome versions, macOS browsers with GPU sandboxing issues), it retries with `delegate: 'CPU'`. The selected delegate is exposed via `getDelegate()`. CPU is slower but always available — a user with a working browser always gets a working detector.

### CaptureView layout (live HUD)
The video card stacks four layers inside `.video-card`, in DOM order:

1. `<video>` and `<canvas className="overlay">` — the live feed and landmark dots.
2. `<div className="face-guide">` — a centered dashed oval (4:5 aspect ratio, `min(48%, 260px)` wide). Colour-coded from `framingStatus`. Visible always so users see where to look, even before the camera starts.
3. `<div className="instruction-banner">` — pinned to the top of the video with a downward gradient. `prompt` text is `1.5rem / 600`, `role="status" aria-live="polite"`. States, in priority order:
     - Active challenge (running only) → the prompt text in accent teal + "Challenge N of M"
     - `getready` → "Starting in 3" / "Hold still and keep your face inside the circle."
     - `acquiring` → "Position your face in the circle" / "The session starts once your face is framed."
     - running, between challenges → "Keep following the prompts"
4. `<div className="hud-row">` — `top: 116px` row under the banner. Left: a phase chip (Framing / Get ready / Recording) plus the timer, which shows the full duration until the session is actually running. Right: the signal chips in a single column, fixed order via `CHIP_ORDER`.

Two more overlays sit on top of all four, both `pointer-events: none`:

- `.capture-debug` (bottom-left, mono) shows `face 12.4% of frame` or `no face detected`. It exists because silent detection failure is indistinguishable from a camera problem otherwise.
- `.capture-error` (bottom, red) replaces it when the landmarker throws, showing the resolved error message.

The `SignalHUD` chips each carry an `<InfoTip>` so the hover provenance popups from the results page are also available live during the session.

Three more overlays sit on top of all four, all `pointer-events: none`:

- `.capture-debug` (bottom-left, mono) shows `face 12.4% of frame` or `no face detected`. It exists because silent detection failure is indistinguishable from a camera problem otherwise.
- `.capture-error` (bottom, red) replaces it when the landmarker throws, showing the resolved error message.
- `.capture-paused` (centred) while `document.hidden`, since rAF stops in a background tab.

Session aborts (`onAbort`) fire when no usable face is found within
`ACQUIRE_TIMEOUT_MS` (12s), when the camera track ends, or when the
**black-frame watchdog** fires. Both route back to setup without writing a row,
so a failed attempt never pollutes the results table.

**Black-frame watchdog.** `CaptureView` downscales the video to 32x32 every
`BLACK_PROBE_INTERVAL_MS` (400ms) and takes mean Rec.709 luminance. Below
`BLACK_LUMA_THRESHOLD` (4) for more than `BLACK_HOLD_MS` (1.5s) it aborts with
`camera_black_frames`. This exists because a camera can stay `active` and report
valid dimensions while decoding every frame to black, which fires neither
`ended` nor `mute`. Two reasons this matters: the user gets a real message in
~1.5s instead of a 12s silent wait, and MediaPipe is never fed empty frames.
Those empty frames were the actual source of the bogus `face 0.0% of frame`
readout, since the detector returned a degenerate 478-point cluster.

**Capture gets its own track.** The preview and capture views each own a
`<video>` element, so entering capture unmounts the one the stream was playing
in. Handing that stream to a fresh element can leave it live but black.
`startCapture()` therefore opens a dedicated track. MediaPipe stays warm because
the landmarker is a module singleton, so this costs no model reload.

### The shareable results route

`/liveness/s/<sessionId>` is served as the SPA shell by the backend. `App.tsx`
parses the id out of `location.pathname` with `sessionIdFromPath()`, fetches
`apiSessionUrl(id)`, and renders `ResultView` instead of the live app. Because
the id is read once on mount, navigating between results needs a full page
load: use `leaveSharedView()` to return to `/liveness/`.

`sessionIdFromPath()` returns the raw id whenever the path *is* a results
route, and `isValidSessionId()` separately decides whether it is usable. That
split matters: returning `null` for a malformed id silently drops the visitor
onto the live camera app, which reads as a broken page. A bad id must render
"Result not found" instead. Covered by `src/session/__tests__/api.test.ts`.

### Adding a new signal
1. Add a module under `frontend/src/signals/` exporting `createXState`, `updateX`, `xSignal`.
2. Add the `SignalKind` to `types/index.ts` (and the matching `SIGNAL_WEIGHT`, `SIGNAL_LABEL` in `session/constants.ts`).
3. Update `DURATION_CONFIG[*].signalsRequired` to include it for whichever durations need it.
4. Wire `updateX` into the tick in `session/runtime.ts`.
5. Add a `PROVENANCE` entry in `components/provenance.ts` with `label`, `source`, `method`, `weight`.
6. Write a vitest fixture under `src/signals/__tests__/` using pure-function calls.
7. Render the chip in `CaptureView.tsx` and the row in `ResultView.tsx`.

### Adding a new PAD heuristic
1. Add the metric computation in `pad/pad.ts` (compute from a `PadSample`).
2. Aggregate it in `PadReducer.result()`, which returns a `PadFinding` with `kind`, `metric`, `threshold`, `fired`.
3. Add the `PadKind` to the `types/index.ts` `PadFinding.kind` union.
4. Add the label + provenance in `ResultView.tsx` and `components/provenance.ts`.

### Adding a new challenge prompt
1. Add the kind to `signals/challenge.ts` `CHALLENGE_PROMPTS` (it feeds `ALL_CHALLENGE_KINDS` automatically).
2. Add a `case` to `detectChallengeSatisfaction(kind, inputs: ChallengeInputs)`. The switch ends in a `never` exhaustiveness check, so a missing kind is a compile error, not a silent `undefined`.
3. If it needs a signal that is not already on `ChallengeInputs` (blink count, yaw, pitch, gaze offset, mouth open, smile), add it there and populate it in `runtime.ts`.
4. The runtime picks N challenges per duration automatically; no further wiring.

---

## Recent fixes — do not undo these

Each of these was a real bug found in review. Reverting any of them reintroduces it.

| Area | Was | Now |
|---|---|---|
| Capture loop | `onComplete` in the effect deps; every App re-render tore down the RAF loop mid-session | held in `onCompleteRef`, omitted from deps |
| `look_left` challenge | satisfied by head yaw, not gaze | reads the real iris offset |
| Specular PAD | compared a **mean** to `30`; the mean of pixels all `>= 220` can never be `< 30`, so it never fired | computes variance, threshold rescaled to `specularMaxVariance` |
| PAD spectrum | naive O(N²) DFT, ~1M trig calls per sample | radix-2 Cooley-Tukey FFT |
| Landmark draw | 478 × `beginPath`/`arc`/`fill` per frame | one batched path |
| ROI crop | full-video `drawImage` every frame | throttled to `PAD_ROI_INTERVAL_MS` (1 Hz) |
| SPA catch-all | `FileResponse(DIST_DIR / full_path)`, no containment check | `resolve()` then `is_relative_to(DIST_DIR)` |
| Static assets | mounted at `/assets` while the site serves from `$SITE_BASE`, so hashed JS fell through to the SPA shell with `no-cache` | mounted at `{SITE_BASE}/assets`, immutable |
| `look_left` / typing | `kind: 'challenge' as any` type lie | own `ChallengeResult` type + `never` exhaustiveness check |
| Capture video | reused the preview `MediaStream` on a fresh `<video>`; the element could stay `active` and report dimensions while decoding **every frame to black** | `startCapture()` opens a dedicated track per capture phase (`App.tsx`) |
| Black frames | undetected: `ended`/`mute` never fire, MediaPipe returns a degenerate landmark cluster, user saw a bogus `face 0.0%` then a silent bounce after 12s | `meanLuma` watchdog (`CaptureView.tsx`) aborts in ~1.5s with `camera_black_frames` |
| Abort feedback | `onAbort(reason)` was called with a reason and `App.handleAbort` ignored it, so every abort bounced silently | `abortMessage(reason)` in `constants.ts`, rendered as `.notice` on setup |
| Confirm capture | confirm crops appended into `selfieCrops` then `[...prev, ...c].slice(0, 4)` on an array the 15s session had already filled, so every confirm frame was discarded. The `confirm` image slot got a session frame, and the "same person" check compared two frames from one session, so it always passed | Confirm crops arrive on `onComplete(payload, selfies)` separately from session selfies; `ekyc/confirm.ts` holds `lastCrop` / `canAttemptMatch` / `fallbackConfirmed` as pure rules |
| Face match race | `onSelfies` then `onComplete` fired back-to-back; App read `selfieEmbeddings` / `confirmCrops` from React state that had not updated yet, so match stayed null and confirm fell back to blink | `CaptureView` passes crops with `onComplete(payload, selfies)`; App awaits `embedSelfieCrops` before `bestMatch` / confirm compare |

---

## Backend

### File layout
```
backend/
├── requirements.txt      fastapi, uvicorn, pydantic.
├── app/main.py           FastAPI app, SQLite via stdlib, static SPA mount.
└── tests/test_main.py    pytest fixtures using fastapi TestClient.
```

### Endpoints
- `POST /api/sessions` — body is `SessionPayload`. Returns `{sessionId}` with 201. Idempotent on `session_id`.
- `GET /api/sessions/{id}` — returns stored payload, 404 if missing.
- `GET /health` — liveness for Caddy / Docker healthcheck.
- `GET /` and `GET /s/{id}` — SPA shell when `frontend/dist` exists; placeholder HTML otherwise.

### Environment variables
- `LIVENESS_DB` — SQLite file location. Default `backend/liveness.db`.
- `LIVENESS_DIST` — path to the built SPA directory. Default `frontend/dist`.
- `LIVENESS_BASE` — the Vite `base` the site is served under. Default `/liveness`. Must match `vite.config.ts` or the hashed bundle and wasm resolve to the wrong path. Set to `""` for a root-served deploy.
- `LIVENESS_SECURITY_HEADERS` — `1` to emit CSP/X-Content-Type-Options/Referrer-Policy from this service. Leave unset behind nginx. See Security posture.

### Security posture
This service is unauthenticated by design (demo), so the input surface is bounded deliberately:
- **Every field has an explicit bound.** Unbounded lists or strings on an open POST endpoint let a single client write arbitrary data into the DB. `Field(max_length=...)` on lists, strings and the signals dict.
- **The SPA catch-all resolves and contains its path.** `spa()` does `(DIST_DIR / full_path).resolve()` then `is_relative_to(DIST_DIR)` before serving. Without that check, `GET /../../etc/passwd` reads outside the build directory. `tests/test_main.py` covers the encoded variants.
- **Security headers are OFF by default** (`LIVENESS_SECURITY_HEADERS=1` enables them). Browsers enforce the *intersection* of every CSP they receive. nginx already sends `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:`; adding a second, stricter policy from here collapses the intersection to `script-src 'self'`, which blocks WebAssembly compilation and makes MediaPipe fail with "detector failed to load". Only enable these when FastAPI is exposed directly.
- **Unknown verdicts are normalised to `fail`** so a client cannot write an arbitrary verdict string through.
- Known gaps, stated plainly: no rate limiting, no auth, no CSRF. Add all three before exposing this publicly.

### Conventions
- **stdlib sqlite3**, no ORM. Single `init_db()` at startup creates `sessions` table with `created_at` index and enables WAL.
- **`row_factory = sqlite3.Row`** for dict-like access.
- **`CREATE TABLE IF NOT EXISTS` never alters an existing table.** New columns are added through the `MIGRATIONS` tuple applied by `_migrate()` at startup. Skipping this makes every write fail with `table sessions has no column named ...` on any database created by an earlier release. `tests/test_main.py::test_existing_database_is_migrated` covers it.
- **Always commit explicitly** at end of write paths (sqlite3 in autocommit mode outside an explicit `with`).
- **Pydantic v2** models for request bodies. `Field(..., min_length=..., ge=..., le=...)` for invariants.
- **Cache policy**: `$SITE_BASE/assets/` and `$SITE_BASE/liveness/wasm/` get `max-age=31536000, immutable`. `index.html` gets `no-cache`. Getting this backwards means shipping a stale bundle, or re-downloading 15 MB of wasm on every visit. Assets are mounted at `{SITE_BASE}/assets` (not `/assets`) because the built `index.html` references its bundle under the base path — mounting at the root means the hashed bundle falls through to the SPA catch-all and is served with `no-cache`.
- **Single-process** FastAPI app — no background workers needed, SQLite locks keep things consistent for demo scale.
- **JSON-encoded subfields** in SQLite (`signals_json`, `pad_json`, `challenges_json`, `provenance_json`). Avoids normalisation for the demo.

### Scaling notes
- This is a demo. For production: replace SQLite with Postgres, add auth (the `/api/sessions` endpoint is currently open), add rate limiting, add a separate write DB for sessions vs read replicas, add CSRF on POST.

---

## Build & deploy

### Local dev
```bash
# Terminal 1 — frontend
cd frontend
npm install
npm run dev          # :5173, proxies /api → :8000

# Terminal 2 — backend
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Open http://localhost:5173/liveness/ (the Vite `base`). The `predev` hook downloads the wasm on first run, so the first start takes a few seconds longer.

### Tests
```bash
cd frontend && npx vitest run      # 88 tests (signals, framing/oval, ekyc docs/decision/confirm/embed/ocr/imagePrep, face match/align, routing)
cd backend  && python -m pytest    # 42 tests: sessions, OCR mock/retry/timeout, cases/review, auth, media, migration, rate limit, purge sync
```

### Production build
```bash
cd frontend && npm run build      # prebuild → tsc → vite build
ls frontend/dist                  # bundled SPA + wasm/
```

### Production deploy (nginx + systemd)

Topology on `radr.nxtdev.xyz`:

```
nginx (edge, TLS)
  ├─ /liveness/assets/  → static, expires 1y immutable
  ├─ /liveness/wasm/    → static, expires 1y immutable
  ├─ /liveness/api/     → proxy_pass → 127.0.0.1:8000/api/   (strips the prefix)
  └─ /liveness          → proxy_pass → 127.0.0.1:8000         (URI passed intact)
liveness.service (systemd) → uvicorn, WorkingDirectory=/var/www/liveness
```

nginx config lives at `/etc/nginx/snippets/liveness.conf`, included from
`/etc/nginx/sites-enabled/osnai`. The same file hosts `/simosnai`, a separate
co-tenant app. **Do not edit that nginx config** — this app is a guest on it.

Deploy from the local machine:

```bash
# 1. Build the SPA (prebuild → tsc → vite build)
cd frontend && npm ci && npm run build

# 2. Ship it. Stage then swap so a half-copied dist is never served.
rsync -az --delete frontend/dist/ radr-vps:/var/www/liveness/public.staging/
ssh radr-vps 'cd /var/www/liveness && rm -rf public.prev && mv public public.prev && mv public.staging public'

# 3. Ship the backend package (all app/ modules)
rsync -az --exclude='__pycache__' --exclude='*.db' --exclude='.env' backend/app/ radr-vps:/var/www/liveness/app/

# 4. Secrets (once): /etc/liveness.env with MINIMAX_*, REVIEWER_*, LIVENESS_MEDIA_DIR
#    and EnvironmentFile=/etc/liveness.env on the systemd unit. Media dir owned by ubuntu.

# 5. Restart
ssh radr-vps 'sudo systemctl daemon-reload && sudo systemctl restart liveness.service'

# 6. Verify: exactly ONE CSP header, or MediaPipe fails to compile its wasm
curl -sI https://radr.nxtdev.xyz/liveness/ | grep -ci content-security-policy   # must be 1
```

Notes:
- `LIVENESS_DIST=/var/www/liveness/public`, `LIVENESS_DB=/var/www/liveness/data/liveness.db`,
  set in the unit file.
- The unit runs `/usr/bin/python3` directly. OCR uses stdlib urllib; no extra pip packages
  are required on the VPS. The `.venv/` in the app directory has a broken shebang and is unused.
- Case media: `/var/www/liveness/data/media` (outside `public/`). Prefer excluding it from backups.
- **The wasm is cached immutably for a year** under stable filenames. If a MediaPipe or ORT
  version changes, version the path or bust the cache.
- Backups: `~/backups/liveness/<timestamp>/` on the VPS.

### Vercel deploy (frontend only)
`vercel.json` at the repo root configures Vercel to build the SPA explicitly:
- `buildCommand`: `cd frontend && npm install --no-audit --no-fund && npm run build`
- `outputDirectory`: `frontend/dist`
- SPA rewrites so `/s/{id}` falls through to `index.html`.

On Vercel, **no backend is deployed** — `/api/sessions` POSTs will fail. The frontend handles this gracefully: the verdict still renders, just nothing persists. To enable persistence on Vercel, add a Vercel Serverless Function under `api/sessions.ts` and point it at Vercel KV / Neon Postgres.

---

## Known limits (also in README)

- **Mobile browsers are in scope for the eKYC journey**; the multi-camera picker remains desktop-oriented.
- **Heuristic PAD**, not a trained anti-spoofing model. Catches flat printouts and naive screen replay; high-quality masks or angled displays may pass.
- **Hover-only tooltips.** No touch support (intentional — desktop-first scope).
- **Demo-grade thresholds.** Calibrate against your actual cameras and users. The fixtures in `src/signals/__tests__/` exist so threshold tuning is measurable rather than guesswork.

---

## File-creation checklist (the things to forget)

When creating files, run through this list:
- New component → update `App.tsx` to render it; add CSS in `styles.css`; add tests if it has logic.
- New signal type → register in `types/index.ts`, `constants.ts`, `runtime.ts`, `provenance.ts`, `CaptureView.tsx`, `ResultView.tsx`.
- New PAD heuristic → register in `types/index.ts`, `pad.ts`, `ResultView.tsx`, `provenance.ts`.
- New backend endpoint → add route, add Pydantic model, add pytest case.
- New environment variable → document in this file and in the relevant module's docstring.

## Style

- No emojis. No decorative comments. Keep code minimal.
- TypeScript strict. `noUnusedLocals` and `noUnusedParameters` are on — clean up imports.
- Pure-function testability for any stateful code (signal tracking, runtime). Hit when porting logic so it's unit-testable without DOM.
- CSS variables for colors, no inline styles except for dynamic positioning.
- One CSS file, no preprocessors, no Tailwind, no CSS-in-JS.
- Match existing file style for thresholds (constants exported from the module, named UPPER_SNAKE).
- Don't commit `frontend/public/liveness/wasm/` — prebuild regenerates it.
- Don't commit `frontend/dist/`, `backend/liveness.db`, `.venv`, or `node_modules/`.

## Where to start when picking up the project

1. Read this file and the `README.md`.
2. Skim `frontend/src/session/runtime.ts` and `frontend/src/session/constants.ts` — these are the heart of the liveness logic.
3. Run `cd frontend && npm install && npm run dev` and complete a session at
   http://localhost:5173/liveness/.
4. Run `npx vitest run` and `cd backend && python -m pytest` to confirm everything is green before making changes.
5. Pick a task. Most extensions are localised to one or two modules — see the "Adding a new X" sections above.

## Verify before you claim done

Docs in this repo drift. Run the block below before reporting any change as finished,
and re-check any number you quote from this file against the code.

```bash
cd frontend
npx tsc -b --noEmit          # 0 errors required (strict + noUnusedLocals)
npx vitest run               # 88 tests
npx vite build               # dist/assets/*.js + dist/liveness/wasm/ (MediaPipe + ORT + face model)

cd ../backend
. .venv/bin/activate
python -m pytest tests -q    # 42 tests
```

Spot-checks that catch the mistakes this codebase is prone to:

```bash
# No `any` outside tests.
grep -rn ": any\|as any" frontend/src --include="*.ts*" | grep -v __tests__   # expect nothing

# No em-dash in user-visible strings (comments and CSS comments are fine).
grep -rn "—\|–" frontend/src frontend/index.html | grep -vE "//|^\s*\*"        # expect nothing

# The three base-path constants must agree.
grep -n "base:" frontend/vite.config.ts
grep -n "const BASE" frontend/src/session/landmarker.ts
grep -n "SITE_BASE = " backend/app/main.py                                    # all must be /liveness
```

If you change a threshold, a file layout, a test count, or a base path, update the
matching line in this file in the same commit.