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
/**
 * Why a session ended without producing a verdict.
 *
 * The capture view aborts for several reasons and the user must be told which,
 * otherwise every abort looks like the same silent bounce back to setup.
 */
export const ABORT_MESSAGES: Record<string, string> = {
  no_face_acquired:
    'No face was detected in time. Make sure you are facing the camera in good light.',
  face_too_small:
    'Your face was found but it did not fill enough of the frame. Move closer to the camera and start a new session.',
  camera_disconnected:
    'The camera stopped delivering frames. Reconnect it or close any other app using it.',
  camera_black_frames:
    'The camera is delivering black frames. Another app is probably holding it.',
  camera_ended:
    'The camera was disconnected. Reconnect it and start a new session.',
};

/** Human-readable text for an abort reason, with a safe fallback. */
export function abortMessage(reason: string): string {
  return ABORT_MESSAGES[reason] ?? 'The session ended before it started.';
}
