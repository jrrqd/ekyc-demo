import { describe, it, expect } from 'vitest';
import {
  createFramingState,
  updateFraming,
  framingStatus,
  FRAME_MIN_AREA,
  FRAME_MAX_JITTER,
} from '../framing';

describe('framing state', () => {
  it('isolates EMA state between sessions', () => {
    const a = createFramingState();
    // warm up session A: large face, centered
    for (let i = 0; i < 30; i++) {
      updateFraming(a, 0.5, 0.5, 0.5, 0.5, 1, 1, i);
    }
    expect(a.areaEMA).toBeGreaterThan(0.2);

    // session B starts fresh
    const b = createFramingState();
    expect(b.areaEMA).toBe(0);
    expect(b.jitterEMA).toBe(0);
  });

  it('returns lost when area below threshold', () => {
    const s = createFramingState();
    for (let i = 0; i < 30; i++) {
      updateFraming(s, 0.5, 0.5, 0.05, 0.05, 1, 1, i);
    }
    expect(framingStatus(s)).toBe('lost');
  });

  it('returns stable when face is centered and large enough', () => {
    const s = createFramingState();
    // face covers 0.4 of the frame (large), centered
    for (let i = 0; i < 30; i++) {
      updateFraming(s, 0.5, 0.5, 0.6, 0.6, 1, 1, i);
    }
    expect(framingStatus(s)).toBe('stable');
  });

  it('returns unsteady when jitter exceeds threshold', () => {
    const s = createFramingState();
    for (let i = 0; i < 10; i++) {
      // jitter alternates between 0 and 0.5
      const x = i % 2 === 0 ? 0.0 : 0.5;
      updateFraming(s, x, 0.5, 0.4, 0.4, 1, 1, i);
    }
    expect(framingStatus(s)).toBe('unsteady');
  });

  it('exposes FRAME_MIN_AREA and FRAME_MAX_JITTER as the gating thresholds', () => {
    expect(FRAME_MIN_AREA).toBe(0.06);
    expect(FRAME_MAX_JITTER).toBe(0.04);
  });
});