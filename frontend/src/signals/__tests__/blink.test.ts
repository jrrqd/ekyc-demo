import { describe, it, expect } from 'vitest';
import {
  createBlinkState,
  updateBlink,
  blinkSignal,
  BLINK_MIN_CLOSED_MS,
} from '../blink';

describe('blink signal', () => {
  it('counts an open→closed→open cycle as one blink', () => {
    const s = createBlinkState();
    let t = 0;
    updateBlink(s, 0.0, 0.0, t);
    t += 30;
    updateBlink(s, 0.85, 0.85, t);
    expect(s.closed).toBe(true);
    t += BLINK_MIN_CLOSED_MS + 20;
    updateBlink(s, 0.85, 0.85, t);
    t += 30;
    updateBlink(s, 0.0, 0.0, t);
    expect(s.blinkCount).toBe(1);
    expect(blinkSignal(s, 1).status).toBe('pass');
  });

  it('does not count a too-short close', () => {
    const s = createBlinkState();
    let t = 0;
    updateBlink(s, 0.0, 0.0, t);
    t += 5;
    updateBlink(s, 0.85, 0.85, t);
    t += 5;
    updateBlink(s, 0.0, 0.0, t);
    expect(s.blinkCount).toBe(0);
  });

  it('uses max of left/right so a one-eye blink still counts', () => {
    const s = createBlinkState();
    let t = 0;
    updateBlink(s, 0.0, 0.0, t);
    t += 30;
    updateBlink(s, 0.0, 0.85, t);
    expect(s.closed).toBe(true);
    t += BLINK_MIN_CLOSED_MS + 20;
    updateBlink(s, 0.0, 0.85, t);
    t += 30;
    updateBlink(s, 0.0, 0.0, t);
    expect(s.blinkCount).toBe(1);
  });
});