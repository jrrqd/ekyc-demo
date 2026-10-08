import { SIGNAL_WEIGHT } from '../session/constants';
import type { SignalResult } from '../types';

export const YAW_TARGET_DEG = 25;
export const PITCH_TARGET_DEG = 20;
export const HEAD_HOLD_MS = 200;

export interface HeadPoseState {
  yawReachedLeftMs: number | null;
  yawReachedRightMs: number | null;
  pitchReachedUpMs: number | null;
  pitchReachedDownMs: number | null;
  yawL: number;
  yawR: number;
  pitchU: number;
  pitchD: number;
  /** Timestamp of whichever axis reached its threshold first. */
  passedAtMs: number | null;
}

export function createHeadPoseState(): HeadPoseState {
  return {
    yawReachedLeftMs: null,
    yawReachedRightMs: null,
    pitchReachedUpMs: null,
    pitchReachedDownMs: null,
    yawL: 0,
    yawR: 0,
    pitchU: 0,
    pitchD: 0,
    passedAtMs: null,
  };
}

export function matrixToYawPitchDeg(matrix: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  // MediaPipe facialTransformationMatrixes[0].data is a row-major 4x4 rotation.
  // Sign conventions: yaw = atan2(-m20, m22), pitch = -asin(m21), roll = atan2(-m10, m11).
  // MediaPipe reports "looking up" as negative pitch and "turning right" as negative yaw.
  // We flip both so the threshold logic reads naturally (positive yaw = turned right).
  const m = matrix as unknown as number[];
  const m10 = m[4], m11 = m[5], m20 = m[8], m21 = m[9], m22 = m[10];
  const yaw = -Math.atan2(-m20, m22) * (180 / Math.PI);
  const pitch = Math.asin(Math.max(-1, Math.min(1, m21))) * (180 / Math.PI);
  const roll = -Math.atan2(-m10, m11) * (180 / Math.PI);
  return { yaw, pitch, roll };
}

export function updateHeadPose(
  state: HeadPoseState,
  matrix: ArrayLike<number>,
  nowMs: number,
): HeadPoseState {
  const { yaw, pitch } = matrixToYawPitchDeg(matrix);
  const before =
    state.yawReachedLeftMs ?? state.yawReachedRightMs ??
    state.pitchReachedUpMs ?? state.pitchReachedDownMs;

  if (yaw > YAW_TARGET_DEG && state.yawReachedRightMs === null) {
    state.yawReachedRightMs = nowMs;
    state.yawR = Math.max(state.yawR, yaw);
  }
  if (yaw < -YAW_TARGET_DEG && state.yawReachedLeftMs === null) {
    state.yawReachedLeftMs = nowMs;
    state.yawL = Math.min(state.yawL, yaw);
  }
  if (pitch > PITCH_TARGET_DEG && state.pitchReachedUpMs === null) {
    state.pitchReachedUpMs = nowMs;
    state.pitchU = Math.max(state.pitchU, pitch);
  }
  if (pitch < -PITCH_TARGET_DEG && state.pitchReachedDownMs === null) {
    state.pitchReachedDownMs = nowMs;
    state.pitchD = Math.min(state.pitchD, pitch);
  }

  // Stamp the first axis to cross a threshold, for the results timeline.
  if (state.passedAtMs === null) {
    const after =
      state.yawReachedLeftMs ?? state.yawReachedRightMs ??
      state.pitchReachedUpMs ?? state.pitchReachedDownMs;
    if (after !== null && after !== before) state.passedAtMs = nowMs;
  }
  return state;
}

export function headPoseSignal(state: HeadPoseState, required: number): SignalResult {
  const yawOk = state.yawReachedLeftMs !== null || state.yawReachedRightMs !== null;
  const pitchOk = state.pitchReachedUpMs !== null || state.pitchReachedDownMs !== null;
  const observed = (yawOk ? 1 : 0) + (pitchOk ? 1 : 0);
  return {
    kind: 'headPose',
    status: observed > 0 ? 'pass' : 'fail',
    weight: SIGNAL_WEIGHT.headPose,
    observed,
    required,
    passedAtMs: observed > 0 ? state.passedAtMs ?? undefined : undefined,
    notes: `yaw L ${Math.round(state.yawL)}° / R ${Math.round(state.yawR)}° · pitch U ${Math.round(state.pitchU)}° / D ${Math.round(state.pitchD)}°`,
  };
}