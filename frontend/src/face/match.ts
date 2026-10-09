import type { MatchBand, MatchResult } from '../types';

/** Placeholder thresholds. Calibrate against real ID/selfie pairs. */
export const MATCH_ACCEPT = 0.42;
export const MATCH_REVIEW = 0.32;

export function l2Normalize(v: Float32Array | number[]): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i++) dot += a[i] * b[i];
  return dot;
}

export function bandForScore(
  score: number,
  accept = MATCH_ACCEPT,
  review = MATCH_REVIEW,
): MatchBand {
  if (score >= accept) return 'accept';
  if (score >= review) return 'review';
  return 'reject';
}

export function matchEmbeddings(
  a: Float32Array | number[],
  b: Float32Array | number[],
  accept = MATCH_ACCEPT,
  review = MATCH_REVIEW,
): MatchResult {
  const na = l2Normalize(a);
  const nb = l2Normalize(b);
  const score = cosineSimilarity(na, nb);
  return {
    score,
    band: bandForScore(score, accept, review),
    thresholdAccept: accept,
    thresholdReview: review,
  };
}

/** Pick the selfie embedding with the highest similarity to the card face. */
export function bestMatch(
  card: Float32Array | number[],
  selfies: Array<Float32Array | number[]>,
): MatchResult | null {
  if (selfies.length === 0) return null;
  let best: MatchResult | null = null;
  for (const s of selfies) {
    const m = matchEmbeddings(card, s);
    if (!best || m.score > best.score) best = m;
  }
  return best;
}
