import { describe, it, expect } from 'vitest';
import { matrixToYawPitchDeg } from '../headPose';

describe('matrixToYawPitchDeg', () => {
  it('returns 0,0 for identity matrix', () => {
    const id = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    const r = matrixToYawPitchDeg(id);
    expect(Math.abs(r.yaw)).toBeLessThan(0.01);
    expect(Math.abs(r.pitch)).toBeLessThan(0.01);
    expect(Math.abs(r.roll)).toBeLessThan(0.01);
  });

  it('detects a 25° yaw rotation', () => {
    // Rotate around Y by -25° so the head turns to its right (positive yaw).
    const a = (25 * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const R = [
      c, 0, -s, 0,
      0, 1, 0, 0,
      s, 0, c, 0,
      0, 0, 0, 1,
    ];
    const r = matrixToYawPitchDeg(R);
    expect(Math.abs(r.yaw - 25)).toBeLessThan(0.5);
  });

  it('detects a 20° pitch rotation looking up', () => {
    // Looking up = positive pitch. Head tilted backward by 20°
    // produces m21 = -sin(20) when the rotation matrix is built so
    // that looking forward maps to m21 = 0, m22 = 1.
    const a = (20 * Math.PI) / 180;
    const c = Math.cos(a);
    const R = [
      1, 0, 0, 0,
      0, c, -Math.sin(a), 0,
      0, Math.sin(a), c, 0,
      0, 0, 0, 1,
    ];
    const r = matrixToYawPitchDeg(R);
    expect(Math.abs(r.pitch - 20)).toBeLessThan(0.5);
  });
});