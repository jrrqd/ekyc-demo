import { describe, it, expect } from 'vitest';
import { estimateSimilarity } from '../align';

describe('estimateSimilarity', () => {
  it('recovers identity for identical point sets', () => {
    const pts = [
      { x: 10, y: 20 },
      { x: 40, y: 20 },
      { x: 25, y: 50 },
      { x: 15, y: 70 },
      { x: 35, y: 70 },
    ];
    const [a, b, tx, c, d, ty] = estimateSimilarity(pts, pts);
    expect(a).toBeCloseTo(1, 4);
    expect(d).toBeCloseTo(1, 4);
    expect(b).toBeCloseTo(0, 4);
    expect(c).toBeCloseTo(0, 4);
    expect(tx).toBeCloseTo(0, 4);
    expect(ty).toBeCloseTo(0, 4);
  });

  it('recovers a pure translation', () => {
    const src = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    const dst = src.map((p) => ({ x: p.x + 5, y: p.y + 7 }));
    const [a, b, tx, c, d, ty] = estimateSimilarity(src, dst);
    expect(a).toBeCloseTo(1, 4);
    expect(d).toBeCloseTo(1, 4);
    expect(tx).toBeCloseTo(5, 4);
    expect(ty).toBeCloseTo(7, 4);
    expect(Math.abs(b)).toBeLessThan(1e-4);
    expect(Math.abs(c)).toBeLessThan(1e-4);
  });
});
