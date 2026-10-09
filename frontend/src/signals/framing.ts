import { EMASmoother } from './ema';

export interface FramingState {
  areaEMA: number;
  jitterEMA: number;
  sawStableFace: boolean;
  areaSmoother: EMASmoother;
}

export function createFramingState(): FramingState {
  return {
    areaEMA: 0,
    jitterEMA: 0,
    sawStableFace: false,
    areaSmoother: new EMASmoother(0.5),
  };
}

export const FRAME_MIN_AREA = 0.06;
export const FRAME_MAX_JITTER = 0.04;

export function updateFraming(
  state: FramingState,
  cx: number,
  cy: number,
  w: number,
  h: number,
  videoW: number,
  videoH: number,
  _nowMs: number,
): FramingState {
  const area = (w * h) / (videoW * videoH);
  state.areaEMA = state.areaSmoother.push(area);
  const centerJitter = Math.hypot(cx - 0.5, cy - 0.5);
  state.jitterEMA = state.jitterEMA === 0 ? centerJitter : 0.6 * centerJitter + 0.4 * state.jitterEMA;
  state.sawStableFace = state.areaEMA > FRAME_MIN_AREA && state.jitterEMA < FRAME_MAX_JITTER;
  return state;
}

export function framingStatus(state: FramingState): 'stable' | 'unsteady' | 'lost' {
  if (state.areaEMA < FRAME_MIN_AREA) return 'lost';
  if (state.jitterEMA > FRAME_MAX_JITTER) return 'unsteady';
  return 'stable';
}

/** Normalized oval used by the masked face frame (centre, radii as fraction of the shorter card edge). */
export interface OvalGuide {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** Default oval: centred, ~70% of width, 4:5 aspect. */
export const DEFAULT_OVAL: OvalGuide = {
  cx: 0.5,
  cy: 0.48,
  rx: 0.35,
  ry: 0.35 * (5 / 4),
};

export type OvalHint = 'no_face' | 'move_closer' | 'move_back' | 'center' | 'ready';

/**
 * Soft in-oval gate. Generous on purpose: the old area threshold rejected
 * genuine users. Accept when the face centre is inside the oval and its width
 * is between 45% and 95% of the oval width.
 */
export function faceInOval(
  box: { x: number; y: number; w: number; h: number },
  oval: OvalGuide = DEFAULT_OVAL,
): { inside: boolean; hint: OvalHint } {
  if (box.w <= 0 || box.h <= 0) return { inside: false, hint: 'no_face' };
  const fcx = box.x + box.w / 2;
  const fcy = box.y + box.h / 2;
  const nx = (fcx - oval.cx) / oval.rx;
  const ny = (fcy - oval.cy) / oval.ry;
  const centered = nx * nx + ny * ny <= 1;
  const ratio = box.w / (oval.rx * 2);
  if (ratio < 0.45) return { inside: false, hint: 'move_closer' };
  if (ratio > 0.95) return { inside: false, hint: 'move_back' };
  if (!centered) return { inside: false, hint: 'center' };
  return { inside: true, hint: 'ready' };
}