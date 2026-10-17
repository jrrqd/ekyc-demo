/**
 * Decision rules for the 5s confirm capture.
 *
 * The confirm step is a second, independent shoot of the same person that follows
 * the 15s liveness session. It only counts when it produced a frame that can be
 * compared against a frame from the session. Every rule here is pure so the
 * invariants are testable without a DOM.
 */

import type { SelfieCrop, SignalStatus, Verdict } from '../types';

/** Most recent frame from a shoot, or null when the shoot produced nothing. */
export function lastCrop(crops: SelfieCrop[]): SelfieCrop | null {
  return crops.length > 0 ? crops[crops.length - 1] : null;
}

export interface MatchAttemptInput {
  verdict: Verdict;
  confirmCrop: SelfieCrop | null;
  sessionAnchor: Float32Array | null;
}

/**
 * True only when there is something to compare. A failed or spoofed session has
 * no trustworthy anchor, and a missing confirm frame cannot be matched against.
 */
export function canAttemptMatch(input: MatchAttemptInput): boolean {
  return (
    input.verdict !== 'fail' &&
    input.confirmCrop !== null &&
    input.sessionAnchor !== null
  );
}

/**
 * Credit for a confirm capture that produced no comparable frame. The strongest
 * in-session signal stands in, but a failed or spoofed session never confirms.
 */
export function fallbackConfirmed(verdict: Verdict, blink: SignalStatus | undefined): boolean {
  if (verdict === 'fail' || verdict === 'spoof') return false;
  return blink === 'pass';
}