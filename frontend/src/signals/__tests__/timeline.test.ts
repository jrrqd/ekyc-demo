import { describe, it, expect } from 'vitest';
import { createBlinkState, updateBlink, blinkSignal } from '../blink';
import { createMouthState, updateMouth, mouthSignal } from '../mouth';
import { createGazeState, updateGaze, gazeSignal } from '../gaze';

function landmarks(offset: number) {
  const lm = (x: number) => ({ x, y: 0.5, z: 0 });
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < 500; i++) out.push(lm(0.5));
  // left eye: outer 33, inner 133, iris 468 ; right: 263, 362, 473
  out[33] = lm(0.4); out[133] = lm(0.6);
  out[263] = lm(0.4); out[362] = lm(0.6);
  out[468] = lm(0.5 + offset); out[473] = lm(0.5 + offset);
  return out;
}

describe('signal timeline timestamps', () => {
  it('blink records the time of the first satisfying blink', () => {
    const s = createBlinkState();
    updateBlink(s, 0, 0, 0);
    updateBlink(s, 0.9, 0.9, 100);
    updateBlink(s, 0.9, 0.9, 200);
    updateBlink(s, 0, 0, 250); // first blink completes here
    expect(blinkSignal(s, 1).passedAtMs).toBe(250);

    // A second blink must not move the original stamp.
    updateBlink(s, 0.9, 0.9, 400);
    updateBlink(s, 0.9, 0.9, 500);
    updateBlink(s, 0, 0, 550);
    expect(blinkSignal(s, 1).passedAtMs).toBe(250);
  });

  it('blink has no timestamp until it passes', () => {
    const s = createBlinkState();
    expect(blinkSignal(s, 1).passedAtMs).toBeUndefined();
  });

  it('mouth stamps once the hold threshold is crossed', () => {
    const s = createMouthState();
    for (let t = 0; t <= 200; t += 100) updateMouth(s, 0.9, t);
    // 200ms of hold is below the 300ms requirement.
    expect(mouthSignal(s, 1).passedAtMs).toBeUndefined();
    updateMouth(s, 0.9, 400);
    expect(mouthSignal(s, 1).passedAtMs).toBe(400);
    updateMouth(s, 0.9, 600);
    expect(mouthSignal(s, 1).passedAtMs).toBe(400);
  });

  it('gaze stamps once the offset has been held long enough', () => {
    const s = createGazeState();
    for (let t = 0; t <= 300; t += 100) updateGaze(s, landmarks(0.25), t);
    expect(gazeSignal(s, 1).passedAtMs).toBeUndefined();
    updateGaze(s, landmarks(0.25), 600);
    expect(gazeSignal(s, 1).passedAtMs).toBe(600);
  });

  it('gaze resets when the eye returns to centre', () => {
    const s = createGazeState();
    updateGaze(s, landmarks(0.25), 0);
    updateGaze(s, landmarks(0.0), 100);
    updateGaze(s, landmarks(0.25), 200);
    updateGaze(s, landmarks(0.25), 800);
    expect(gazeSignal(s, 1).passedAtMs).toBe(800);
  });
});
