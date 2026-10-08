import { SIGNAL_WEIGHT } from '../session/constants';
import type { SignalResult } from '../types';

export const GAZE_OFFSET_THRESHOLD = 0.15;
export const GAZE_HOLD_MS = 500;

// Eye landmarks: left eye outer corner = 33, inner = 133, top = 159, bottom = 145, iris center ~ 468
// Right eye outer corner = 263, inner = 362, top = 386, bottom = 374, iris center ~ 473
export const EYE_LANDMARKS = {
  left: { outer: 33, inner: 133, iris: 468, top: 159, bottom: 145 },
  right: { outer: 263, inner: 362, iris: 473, top: 386, bottom: 374 },
} as const;

export interface GazeState {
  awaySinceMs: number | null;
  observedMs: number;
  lastOffset: number;
  passedAtMs: number | null;
}

export function createGazeState(): GazeState {
  return { awaySinceMs: null, observedMs: 0, lastOffset: 0, passedAtMs: null };
}

export function gazeOffset(irisX: number, irisY: number, outerX: number, outerY: number, innerX: number, innerY: number): { x: number; y: number; mag: number; width: number } {
  const cx = (outerX + innerX) / 2;
  const cy = (outerY + innerY) / 2;
  const width = Math.hypot(innerX - outerX, innerY - outerY);
  const x = width > 0 ? (irisX - cx) / width : 0;
  const y = width > 0 ? (irisY - cy) / width : 0;
  return { x, y, mag: Math.hypot(x, y), width };
}

export function updateGaze(state: GazeState, landmarks: readonly { x: number; y: number }[], nowMs: number): GazeState {
  const L = EYE_LANDMARKS.left;
  const R = EYE_LANDMARKS.right;
  const lIris = landmarks[L.iris];
  const lOuter = landmarks[L.outer];
  const lInner = landmarks[L.inner];
  const rIris = landmarks[R.iris];
  const rOuter = landmarks[R.outer];
  const rInner = landmarks[R.inner];
  if (!lIris || !lOuter || !lInner || !rIris || !rOuter || !rInner) {
    return state;
  }
  const l = gazeOffset(lIris.x, lIris.y, lOuter.x, lOuter.y, lInner.x, lInner.y);
  const r = gazeOffset(rIris.x, rIris.y, rOuter.x, rOuter.y, rInner.x, rInner.y);
  const mag = (l.mag + r.mag) / 2;
  state.lastOffset = mag;
  if (mag > GAZE_OFFSET_THRESHOLD) {
    if (state.awaySinceMs === null) state.awaySinceMs = nowMs;
    state.observedMs = nowMs - state.awaySinceMs;
    if (state.passedAtMs === null && state.observedMs >= GAZE_HOLD_MS) {
      state.passedAtMs = nowMs;
    }
  } else {
    state.awaySinceMs = null;
    state.observedMs = 0;
  }
  return state;
}

export function gazeSignal(state: GazeState, required: number): SignalResult {
  const ok = state.observedMs >= GAZE_HOLD_MS;
  return {
    kind: 'gaze',
    status: ok ? 'pass' : state.observedMs > 0 ? 'warn' : 'fail',
    weight: SIGNAL_WEIGHT.gaze,
    observed: ok ? 1 : 0,
    required,
    passedAtMs: ok ? state.passedAtMs ?? undefined : undefined,
    notes: `max offset ${(state.lastOffset).toFixed(2)} · held ${Math.round(state.observedMs)}ms`,
  };
}