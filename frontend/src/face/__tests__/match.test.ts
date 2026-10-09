import { describe, it, expect } from 'vitest';
import {
  cosineSimilarity,
  l2Normalize,
  matchEmbeddings,
  bandForScore,
  bestMatch,
} from '../match';

describe('match', () => {
  it('normalizes to unit length', () => {
    const v = l2Normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
  });

  it('returns 1 for identical vectors', () => {
    const a = [0.1, 0.2, 0.3];
    expect(cosineSimilarity(l2Normalize(a), l2Normalize(a))).toBeCloseTo(1, 5);
  });

  it('bands scores', () => {
    expect(bandForScore(0.5)).toBe('accept');
    expect(bandForScore(0.35)).toBe('review');
    expect(bandForScore(0.1)).toBe('reject');
  });

  it('picks the best selfie', () => {
    const card = l2Normalize([1, 0, 0]);
    const selfies = [l2Normalize([0.2, 0.8, 0]), l2Normalize([0.9, 0.1, 0])];
    const best = bestMatch(card, selfies)!;
    expect(best.score).toBeGreaterThan(0.8);
  });

  it('matchEmbeddings is symmetric', () => {
    const a = [1, 2, 3];
    const b = [3, 2, 1];
    expect(matchEmbeddings(a, b).score).toBeCloseTo(matchEmbeddings(b, a).score);
  });
});
