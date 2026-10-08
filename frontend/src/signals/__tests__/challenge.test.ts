import { describe, it, expect } from 'vitest';
import {
  pickRandomChallenges,
  detectChallengeSatisfaction,
  challengeSignal,
  challengeRuntime,
  ALL_CHALLENGE_KINDS,
  type ChallengeInputs,
} from '../challenge';

const idle: ChallengeInputs = {
  blinkCount: 0,
  yawDeg: 0,
  pitchDeg: 0,
  gazeOffsetMag: 0,
  mouthOpen: false,
  smile: false,
};

const inputs = (over: Partial<ChallengeInputs>): ChallengeInputs => ({ ...idle, ...over });

describe('challenge selection', () => {
  it('picks n unique challenges', () => {
    const out = pickRandomChallenges(3, () => 0);
    expect(out.length).toBe(3);
    expect(new Set(out).size).toBe(3);
  });

  it('never asks for more than the pool holds', () => {
    const out = pickRandomChallenges(ALL_CHALLENGE_KINDS.length + 5, () => 0);
    expect(out.length).toBe(ALL_CHALLENGE_KINDS.length);
  });

  it('spaces issued times evenly inside the session window', () => {
    const runtimes = challengeRuntime(['blink_twice', 'turn_left'], 12000, 0);
    expect(runtimes).toHaveLength(2);
    expect(runtimes[0].issuedAtMs).toBe(4000);
    expect(runtimes[1].issuedAtMs).toBe(8000);
    // Deadlines must not overlap the next issue time.
    expect(runtimes[0].deadlineMs).toBeLessThan(runtimes[1].issuedAtMs);
  });
});

describe('detectChallengeSatisfaction', () => {
  it('blink_twice needs two completed blinks', () => {
    expect(detectChallengeSatisfaction('blink_twice', inputs({ blinkCount: 2 }))).toBe(true);
    expect(detectChallengeSatisfaction('blink_twice', inputs({ blinkCount: 1 }))).toBe(false);
  });

  it('turn_left and turn_right read opposite yaw signs', () => {
    expect(detectChallengeSatisfaction('turn_left', inputs({ yawDeg: -25 }))).toBe(true);
    expect(detectChallengeSatisfaction('turn_left', inputs({ yawDeg: 25 }))).toBe(false);
    expect(detectChallengeSatisfaction('turn_right', inputs({ yawDeg: 25 }))).toBe(true);
    expect(detectChallengeSatisfaction('turn_right', inputs({ yawDeg: -25 }))).toBe(false);
  });

  it('look_up reads pitch, not yaw', () => {
    expect(detectChallengeSatisfaction('look_up', inputs({ pitchDeg: 18 }))).toBe(true);
    expect(detectChallengeSatisfaction('look_up', inputs({ pitchDeg: -18 }))).toBe(false);
  });

  it('look_left reads the gaze offset rather than head yaw', () => {
    expect(detectChallengeSatisfaction('look_left', inputs({ gazeOffsetMag: 0.2 }))).toBe(true);
    // A head turn alone must not satisfy a gaze challenge.
    expect(detectChallengeSatisfaction('look_left', inputs({ yawDeg: 30 }))).toBe(false);
  });

  it('open_mouth and smile read the blendshape flags', () => {
    expect(detectChallengeSatisfaction('open_mouth', inputs({ mouthOpen: true }))).toBe(true);
    expect(detectChallengeSatisfaction('smile', inputs({ smile: true }))).toBe(true);
    expect(detectChallengeSatisfaction('smile', idle)).toBe(false);
  });

  it('every challenge kind has a handler that does not crash', () => {
    for (const kind of ALL_CHALLENGE_KINDS) {
      expect(typeof detectChallengeSatisfaction(kind, idle)).toBe('boolean');
    }
  });
});

describe('challengeSignal', () => {
  const rec = (satisfied: boolean) => ({ prompt: 'x', issuedAtMs: 0, satisfied });

  it('passes when the satisfied count meets the requirement', () => {
    expect(challengeSignal([rec(true), rec(true)], 2).status).toBe('pass');
  });

  it('warns when partially satisfied', () => {
    expect(challengeSignal([rec(true), rec(false)], 2).status).toBe('warn');
  });

  it('fails when none satisfied', () => {
    expect(challengeSignal([rec(false), rec(false)], 2).status).toBe('fail');
  });
});