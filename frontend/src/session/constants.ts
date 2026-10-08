import type { Duration, SignalKind } from '../types';

export interface DurationConfig {
  signalsRequired: SignalKind[];
  numChallenges: number;
  padSampleEveryMs: number;
}

export const DURATION_CONFIG: Record<Duration, DurationConfig> = {
  5: {
    signalsRequired: ['blink'],
    numChallenges: 1,
    padSampleEveryMs: 1500,
  },
  15: {
    signalsRequired: ['blink', 'mouth', 'headPose'],
    numChallenges: 2,
    padSampleEveryMs: 1200,
  },
  30: {
    signalsRequired: ['blink', 'mouth', 'headPose', 'gaze'],
    numChallenges: 3,
    padSampleEveryMs: 1000,
  },
};

export const SIGNAL_WEIGHT: Record<SignalKind, number> = {
  blink: 0.20,
  mouth: 0.15,
  headPose: 0.25,
  gaze: 0.20,
};

export const SIGNAL_LABEL: Record<SignalKind, string> = {
  blink: 'Blink',
  mouth: 'Mouth open',
  headPose: 'Head turn',
  gaze: 'Gaze shift',
};

export const CHALLENGE_WEIGHT = 0.20;