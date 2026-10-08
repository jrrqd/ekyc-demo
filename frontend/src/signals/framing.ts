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