import { SIGNAL_WEIGHT } from '../session/constants';
import type { SignalResult } from '../types';
import { EMASmoother } from './ema';

export const MOUTH_OPEN_THRESHOLD = 0.45;
export const MOUTH_HOLD_MS = 300;

export interface MouthState {
  openSinceMs: number | null;
  heldForMs: number;
  sawOpen: boolean;
  jawSmoother: EMASmoother;
  passedAtMs: number | null;
}

export function createMouthState(): MouthState {
  return {
    openSinceMs: null,
    heldForMs: 0,
    sawOpen: false,
    jawSmoother: new EMASmoother(),
    passedAtMs: null,
  };
}

export function updateMouth(
  state: MouthState,
  jawOpenBlendshape: number,
  nowMs: number,
): MouthState {
  const v = state.jawSmoother.push(jawOpenBlendshape);
  if (v > MOUTH_OPEN_THRESHOLD) {
    if (state.openSinceMs === null) state.openSinceMs = nowMs;
    state.heldForMs = nowMs - state.openSinceMs;
    state.sawOpen = true;
    if (state.passedAtMs === null && state.heldForMs >= MOUTH_HOLD_MS) {
      state.passedAtMs = nowMs;
    }
  } else {
    state.openSinceMs = null;
  }
  return state;
}

export function mouthSignal(state: MouthState, required: number): SignalResult {
  const ok = state.sawOpen && state.heldForMs >= MOUTH_HOLD_MS;
  return {
    kind: 'mouth',
    status: ok ? 'pass' : state.sawOpen ? 'warn' : 'fail',
    weight: SIGNAL_WEIGHT.mouth,
    observed: ok ? 1 : 0,
    required,
    passedAtMs: ok ? state.passedAtMs ?? undefined : undefined,
    notes: state.heldForMs > 0 ? `held ${Math.round(state.heldForMs)}ms` : undefined,
  };
}