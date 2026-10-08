import { describe, it, expect } from 'vitest';
import { gazeOffset } from '../gaze';

describe('gazeOffset', () => {
  it('returns 0 when iris is centered', () => {
    const r = gazeOffset(0.5, 0.5, 0.3, 0.5, 0.7, 0.5);
    expect(r.x).toBeCloseTo(0, 5);
    expect(r.y).toBeCloseTo(0, 5);
  });

  it('normalizes offset by eye width', () => {
    const r = gazeOffset(0.65, 0.5, 0.3, 0.5, 0.7, 0.5);
    // offset 0.15 in absolute coords over eye width 0.4 → 0.375 normalized
    expect(Math.abs(r.x - 0.375)).toBeLessThan(0.0001);
  });
});