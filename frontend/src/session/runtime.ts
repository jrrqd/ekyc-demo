import { DURATION_CONFIG } from './constants';
import type { Duration, PadFinding, SignalKind, SignalResult, SignalStatus, Verdict } from '../types';
import type { Category, Landmark } from './landmarker';
import { blinkSignal, createBlinkState, updateBlink } from '../signals/blink';
import { createMouthState, mouthSignal, updateMouth } from '../signals/mouth';
import { createHeadPoseState, headPoseSignal, matrixToYawPitchDeg, updateHeadPose } from '../signals/headPose';
import { createGazeState, gazeSignal, updateGaze } from '../signals/gaze';
import { createFramingState, framingStatus, updateFraming } from '../signals/framing';
import {
  challengeRecordsWithKinds,
  challengeRuntime,
  challengeSignal,
  detectChallengeSatisfaction,
  pickRandomChallenges,
} from '../signals/challenge';
import { boxIoU, faceBoundingBox, type BoundingBox } from '../pad/roi';
import { PadReducer, type PadSample } from '../pad/pad';

export interface RunInputs {
  landmarks: Landmark[];
  blendshapes: Category[] | null;
  matrix: ArrayLike<number> | null;
  videoEl: HTMLVideoElement;
  videoWidth: number;
  videoHeight: number;
  nowMs: number;
  padCanvas: HTMLCanvasElement | null;
}

export interface SelfieCandidate {
  /** Caller fills in the data URL; runtime only signals that this frame is worth keeping. */
  keep: boolean;
  yawDeg: number;
  eyeOpen: boolean;
}

export interface RunOutputs {
  signals: Record<'blink' | 'mouth' | 'headPose' | 'gaze', SignalResult>;
  pad: PadFinding[];
  challenges: Array<{ prompt: string; issuedAtMs: number; completedAtMs?: number; satisfied: boolean }>;
  bbox: BoundingBox;
  yawDeg: number;
  pitchDeg: number;
  faceDetected: boolean;
  frameAreaPct: number;
  framingStatus: 'lost' | 'unsteady' | 'stable';
  selfie: SelfieCandidate;
}

export function createSessionRuntime(duration: Duration, issuedAtMs: number) {
  // These are `let` because beginSession() re-arms them once the get-ready
  // countdown finishes. Anything observed before that is pre-roll, not part of
  // the measured session.
  let blink = createBlinkState();
  let mouth = createMouthState();
  let head = createHeadPoseState();
  let gaze = createGazeState();
  const framing = createFramingState();
  const pad = new PadReducer();
  pad.reset();

  const cfg = DURATION_CONFIG[duration];
  const challengeKinds = pickRandomChallenges(cfg.numChallenges);
  // Challenges are timed from the real session start, not from construction.
  let runtimes = challengeRuntime(challengeKinds, duration * 1000, issuedAtMs);
  let lastFrameBox: BoundingBox | null = null;
  let iouAccum = 0;
  let iouCount = 0;
  let lastPadSampleMs = 0;
  let lastSelfieMs = 0;
  const SELFIE_INTERVAL_MS = 500;
  const SELFIE_YAW_MAX = 10;

  // Precompute the required-counts map once so the per-frame path never
  // allocates or calls Array.includes.
  const req = (k: SignalKind) => (cfg.signalsRequired.includes(k) ? 1 : 0);

  function buildSignals(): RunOutputs['signals'] {
    return {
      blink: blinkSignal(blink, req('blink')),
      mouth: mouthSignal(mouth, req('mouth')),
      headPose: headPoseSignal(head, req('headPose')),
      gaze: gazeSignal(gaze, req('gaze')),
    };
  }

  return {
    /**
     * Arm the measured session at `nowMs`.
     *
     * Called when the get-ready countdown ends. Re-times the challenge schedule
     * so prompts are spaced across the session rather than across mount-plus-
     * countdown, and discards anything observed during the countdown: a blink
     * or a PAD sample from before the session started must not count toward it.
     */
    beginSession(nowMs: number): void {
      blink = createBlinkState();
      mouth = createMouthState();
      head = createHeadPoseState();
      gaze = createGazeState();
      pad.reset();
      runtimes = challengeRuntime(challengeKinds, duration * 1000, nowMs);
      lastFrameBox = null;
      iouAccum = 0;
      iouCount = 0;
      lastPadSampleMs = 0;
      lastSelfieMs = 0;
    },

    tick(input: RunInputs): RunOutputs {
      const { landmarks, blendshapes, matrix, videoWidth, videoHeight, nowMs, padCanvas } = input;
      const faceDetected = landmarks.length > 0;
      const bbox = faceDetected ? faceBoundingBox(landmarks) : { x: 0, y: 0, w: 0, h: 0 };
      const cx = bbox.x + bbox.w / 2;
      const cy = bbox.y + bbox.h / 2;
      updateFraming(framing, cx, cy, bbox.w, bbox.h, videoWidth, videoHeight, nowMs);

      if (faceDetected && lastFrameBox) {
        iouAccum += boxIoU(bbox, lastFrameBox);
        iouCount += 1;
      }
      if (faceDetected) lastFrameBox = bbox;

      // Blendshape lookups without allocating a fresh dictionary per frame.
      const eyeBlinkLeft = blendshapes?.find((b) => b.categoryName === 'eyeBlinkLeft')?.score ?? 0;
      const eyeBlinkRight = blendshapes?.find((b) => b.categoryName === 'eyeBlinkRight')?.score ?? 0;
      const jawOpen = blendshapes?.find((b) => b.categoryName === 'jawOpen')?.score ?? 0;
      const mouthSmileLeft = blendshapes?.find((b) => b.categoryName === 'mouthSmileLeft')?.score ?? 0;
      const mouthSmileRight = blendshapes?.find((b) => b.categoryName === 'mouthSmileRight')?.score ?? 0;

      updateBlink(blink, eyeBlinkLeft, eyeBlinkRight, nowMs);
      updateMouth(mouth, jawOpen, nowMs);

      let yawDeg = 0, pitchDeg = 0;
      if (matrix) {
        const r = matrixToYawPitchDeg(matrix);
        yawDeg = r.yaw;
        pitchDeg = r.pitch;
        updateHeadPose(head, matrix, nowMs);
      }
      updateGaze(gaze, landmarks, nowMs);

      // Find the active challenge (if any): the first unsatisfied one whose
      // issue time has passed.
      let current = -1;
      for (let i = 0; i < runtimes.length; i++) {
        const c = runtimes[i];
        if (c.issuedAtMs <= nowMs && !c.satisfied) {
          current = i;
          break;
        }
      }
      if (current !== -1) {
        const ch = runtimes[current];
        const ok = detectChallengeSatisfaction(challengeKinds[current], {
          blinkCount: blink.blinkCount,
          yawDeg,
          pitchDeg,
          gazeOffsetMag: gaze.lastOffset,
          mouthOpen: mouth.sawOpen,
          smile: mouthSmileLeft > 0.5 || mouthSmileRight > 0.5,
        });
        if (ok && !ch.satisfied) {
          ch.satisfied = true;
          ch.deadlineMs = nowMs;
        }
      }

      // PAD sampling is decoupled from per-frame work — only every padSampleEveryMs.
      if (padCanvas && faceDetected && nowMs - lastPadSampleMs > cfg.padSampleEveryMs) {
        const sample: PadSample = {
          roiCanvas: padCanvas,
          frameIoU: iouCount > 0 ? iouAccum / iouCount : 0,
          boundingBox: bbox,
          videoW: videoWidth,
          videoH: videoHeight,
        };
        pad.push(sample);
        lastPadSampleMs = nowMs;
      }

      const eyeOpen = eyeBlinkLeft < 0.3 && eyeBlinkRight < 0.3;
      const selfieKeep =
        faceDetected &&
        Math.abs(yawDeg) < SELFIE_YAW_MAX &&
        eyeOpen &&
        nowMs - lastSelfieMs > SELFIE_INTERVAL_MS;
      if (selfieKeep) lastSelfieMs = nowMs;

      return {
        signals: buildSignals(),
        pad: pad.result(),
        challenges: challengeRecordsWithKinds(runtimes, challengeKinds),
        bbox,
        yawDeg,
        pitchDeg,
        faceDetected,
        frameAreaPct: framing.areaEMA,
        framingStatus: faceDetected ? framingStatus(framing) : 'lost',
        selfie: { keep: selfieKeep, yawDeg, eyeOpen },
      };
    },

    finalize(): { signals: RunOutputs['signals']; pad: PadFinding[]; challenges: RunOutputs['challenges']; score: number; verdict: Verdict } {
      const signals = buildSignals();
      const challenges = challengeRecordsWithKinds(runtimes, challengeKinds);
      const padFindings = pad.result();
      const challengeRes = challengeSignal(challenges, cfg.numChallenges);

      const allRequiredPass = cfg.signalsRequired.every((k) => signals[k].status === 'pass');
      const passedSignals = allRequiredPass && challengeRes.status === 'pass';
      const padFires = padFindings.filter((p) => p.fired).length;

      let verdict: Verdict;
      if (!passedSignals) verdict = 'fail';
      else if (padFires >= 2) verdict = 'spoof';
      else if (padFires === 1) verdict = 'review';
      else verdict = 'genuine';

      const score = scoreFromSignals(signals, challengeRes);
      return { signals, pad: padFindings, challenges, score, verdict };
    },
  };
}

function statusValue(status: SignalStatus): number {
  return status === 'pass' ? 1 : status === 'warn' ? 0.5 : 0;
}

function scoreFromSignals(
  signals: RunOutputs['signals'],
  challengeRes: { status: SignalStatus; weight: number },
): number {
  return (
    signals.blink.weight * statusValue(signals.blink.status) +
    signals.mouth.weight * statusValue(signals.mouth.status) +
    signals.headPose.weight * statusValue(signals.headPose.status) +
    signals.gaze.weight * statusValue(signals.gaze.status) +
    challengeRes.weight * statusValue(challengeRes.status)
  );
}