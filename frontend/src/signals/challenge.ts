import { CHALLENGE_WEIGHT } from '../session/constants';
import type { ChallengeRecord, SignalStatus } from '../types';

export type ChallengeKind =
  | 'blink_twice'
  | 'turn_left'
  | 'turn_right'
  | 'look_up'
  | 'open_mouth'
  | 'look_left'
  | 'smile';

export const CHALLENGE_PROMPTS: Record<ChallengeKind, string> = {
  blink_twice: 'Please blink twice',
  turn_left: 'Turn your head left',
  turn_right: 'Turn your head right',
  look_up: 'Look up',
  look_left: 'Look left',
  open_mouth: 'Open your mouth',
  smile: 'Smile',
};

export const ALL_CHALLENGE_KINDS: ChallengeKind[] = Object.keys(CHALLENGE_PROMPTS) as ChallengeKind[];

export function pickRandomChallenges(n: number, rand: () => number = Math.random): ChallengeKind[] {
  const out: ChallengeKind[] = [];
  const pool = [...ALL_CHALLENGE_KINDS];
  while (out.length < n && pool.length > 0) {
    const idx = Math.floor(rand() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

export interface ChallengeRuntime {
  issuedAtMs: number;
  deadlineMs: number;
  satisfied: boolean;
}

export function challengeRuntime(kinds: ChallengeKind[], durationMs: number, issuedAtMs: number): ChallengeRuntime[] {
  const gap = durationMs / (kinds.length + 1);
  return kinds.map((_, i) => ({
    issuedAtMs: issuedAtMs + gap * (i + 1),
    deadlineMs: issuedAtMs + gap * (i + 1) + gap * 0.9,
    satisfied: false,
  }));
}

export function challengeRecordsWithKinds(
  runtimes: ChallengeRuntime[],
  kinds: ChallengeKind[],
): ChallengeRecord[] {
  return runtimes.map((r, i) => ({
    prompt: CHALLENGE_PROMPTS[kinds[i]] ?? 'Pending prompt',
    issuedAtMs: r.issuedAtMs,
    completedAtMs: r.satisfied ? r.deadlineMs : undefined,
    satisfied: r.satisfied,
  }));
}

/**
 * Outcome of the challenge-response track. Deliberately its own shape rather
 * than a `SignalResult`, because a challenge is not a `SignalKind`: it is
 * driven by whichever signal the prompt happens to reference.
 */
export interface ChallengeResult {
  status: SignalStatus;
  weight: number;
  observed: number;
  required: number;
}

export function challengeSignal(records: ChallengeRecord[], required: number): ChallengeResult {
  const satisfied = records.filter((r) => r.satisfied).length;
  return {
    status: satisfied >= required ? 'pass' : satisfied > 0 ? 'warn' : 'fail',
    weight: CHALLENGE_WEIGHT,
    observed: satisfied,
    required,
  };
}

/** Live per-frame inputs the challenge satisfaction check reads. */
export interface ChallengeInputs {
  blinkCount: number;
  yawDeg: number;
  pitchDeg: number;
  gazeOffsetMag: number;
  mouthOpen: boolean;
  smile: boolean;
}

export function detectChallengeSatisfaction(
  kind: ChallengeKind,
  i: ChallengeInputs,
): boolean {
  switch (kind) {
    case 'blink_twice': return i.blinkCount >= 2;
    case 'turn_left': return i.yawDeg < -20;
    case 'turn_right': return i.yawDeg > 20;
    case 'look_up': return i.pitchDeg > 15;
    // Gaze is the honest signal here; head yaw is only a weak proxy for it.
    case 'look_left': return i.gazeOffsetMag > 0.15;
    case 'open_mouth': return i.mouthOpen;
    case 'smile': return i.smile;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}