import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSessionRuntime } from '../../session/runtime';

afterEach(() => vi.restoreAllMocks());

const emptyFrame = {
  landmarks: [],
  blendshapes: null,
  matrix: null,
  videoEl: null as unknown as HTMLVideoElement,
  videoWidth: 640,
  videoHeight: 480,
  padCanvas: null,
};

describe('beginSession', () => {
  it('re-times challenges to the session start, not construction', () => {
    const runtime = createSessionRuntime(15, 0);
    // Issued at construction: first prompt at 15/3 = 5000ms.
    let out = runtime.tick({ ...emptyFrame, nowMs: 5100 });
    expect(out.challenges[0].issuedAtMs).toBe(5000);

    // Re-arm 3s later, as the get-ready countdown ending would.
    runtime.beginSession(3000);
    out = runtime.tick({ ...emptyFrame, nowMs: 8100 });
    expect(out.challenges[0].issuedAtMs).toBe(8000);
  });

  it('discards signals observed before the session started', () => {
    const runtime = createSessionRuntime(15, 0);
    const frame = {
      ...emptyFrame,
      // An open->closed->open blink completes before beginSession.
      blendshapes: [{ categoryName: 'eyeBlinkLeft', score: 0 }] as never,
      nowMs: 0,
    };
    runtime.tick(frame);
    runtime.tick({ ...frame, nowMs: 100, blendshapes: [{ categoryName: 'eyeBlinkLeft', score: 0.9 }] as never });
    runtime.tick({ ...frame, nowMs: 200, blendshapes: [{ categoryName: 'eyeBlinkLeft', score: 0.9 }] as never });
    runtime.tick({ ...frame, nowMs: 300 });
    expect(runtime.tick({ ...frame, nowMs: 400 }).signals.blink.observed).toBe(1);

    runtime.beginSession(1000);
    expect(runtime.tick({ ...frame, nowMs: 1400 }).signals.blink.observed).toBe(0);
  });

  it('resets challenge satisfaction so a pre-roll action cannot satisfy a prompt', () => {
    // Challenge kinds are drawn at random. ALL_CHALLENGE_KINDS follows the
    // key order of CHALLENGE_PROMPTS:
    //   0 blink_twice, 1 turn_left, 2 turn_right, 3 look_up,
    //   4 look_left, 5 open_mouth, 6 smile
    // floor(0.8 * 7) = 5, so open_mouth is drawn first. One frame satisfies it.
    vi.spyOn(Math, 'random').mockReturnValue(0.8);
    const runtime = createSessionRuntime(15, 0);

    const openMouth = [{ categoryName: 'jawOpen', score: 0.9 }] as never;
    runtime.tick({ ...emptyFrame, blendshapes: openMouth, nowMs: 100 });
    runtime.tick({ ...emptyFrame, blendshapes: openMouth, nowMs: 500 });

    const before = runtime.tick({ ...emptyFrame, nowMs: 5200 });
    expect(before.challenges[0].prompt).toBe('Open your mouth');
    expect(before.challenges[0].satisfied).toBe(true);

    // Re-arming must discard that, so a pre-roll action cannot score.
    runtime.beginSession(0);
    const after = runtime.tick({ ...emptyFrame, nowMs: 5200 });
    expect(after.challenges[0].satisfied).toBe(false);
    expect(after.signals.mouth.observed).toBe(0);
  });

  it('does not tick before beginSession when used without it', () => {
    // Guards the invariant that challenges are only armed relative to a start.
    const runtime = createSessionRuntime(5, 1000);
    const out = runtime.tick({ ...emptyFrame, nowMs: 1000 });
    expect(out.challenges).toHaveLength(1);
    expect(out.challenges[0].issuedAtMs).toBeGreaterThan(1000);
  });
});
