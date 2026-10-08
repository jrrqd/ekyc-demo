import { SIGNAL_WEIGHT } from '../session/constants';
import type { SignalResult } from '../types';
import { EMASmoother } from './ema';

export interface BlinkState {
  closed: boolean;
  closedSinceMs: number | null;
  openSinceMs: number | null;
  blinkCount: number;
  /** Timestamp of the blink that reached the requirement, if any. */
  passedAtMs: number | null;
}

export function createBlinkState(): BlinkState {
  return {
    closed: false,
    closedSinceMs: null,
    openSinceMs: null,
    blinkCount: 0,
    passedAtMs: null,
  };
}

// MediaPipe "eyeBlinkX" blendshape: 0 = fully open, 1 = fully closed.
// A blink requires the eye to close (score crosses 0.7) and then reopen
// (score drops below 0.3). The closed phase must last ≥ 60ms.
export const EAR_CLOSED_THRESHOLD = 0.70;
export const EAR_OPEN_THRESHOLD = 0.30;
export const BLINK_MIN_CLOSED_MS = 60;

export function ear(blinkLeft: number, blinkRight: number): number {
  // The MediaPipe "blinkX" blendshape increases as the eye closes
  // (0 = open, 1 = closed). We treat the more-closed eye as the
  // signal source — a wink or full blink both count. So use MAX.
  return Math.max(blinkLeft, blinkRight);
}

export function updateBlink(
  state: BlinkState,
  blinkLeft: number,
  blinkRight: number,
  nowMs: number,
): BlinkState {
  const v = ear(blinkLeft, blinkRight);

  if (!state.closed && v > EAR_CLOSED_THRESHOLD) {
    state.closed = true;
    state.closedSinceMs = nowMs;
    state.openSinceMs = null;
  } else if (state.closed && v < EAR_OPEN_THRESHOLD) {
    const closedFor = state.closedSinceMs ? nowMs - state.closedSinceMs : 0;
    state.closed = false;
    state.closedSinceMs = null;
    state.openSinceMs = nowMs;
    if (closedFor >= BLINK_MIN_CLOSED_MS) {
      state.blinkCount += 1;
      if (state.passedAtMs === null) state.passedAtMs = nowMs;
    }
  }
  return state;
}

export function blinkSignal(
  state: BlinkState,
  required: number,
): SignalResult {
  const satisfied = state.blinkCount >= required;
  return {
    kind: 'blink',
    status: satisfied ? 'pass' : state.blinkCount > 0 ? 'warn' : 'fail',
    weight: SIGNAL_WEIGHT.blink,
    observed: state.blinkCount,
    required,
    passedAtMs: satisfied ? state.passedAtMs ?? undefined : undefined,
  };
}

export { EMASmoother };