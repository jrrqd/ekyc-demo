import { describe, it, expect } from 'vitest';
import { lastCrop, canAttemptMatch, fallbackConfirmed } from '../confirm';
import type { SelfieCrop } from '../../types';

function crop(id: string, atMs: number): SelfieCrop {
  return { dataUrl: `data:image/jpeg;base64,${id}`, atMs, yawDeg: 0 };
}

const anchor = new Float32Array([0.1, 0.2, 0.3]);

describe('lastCrop', () => {
  it('returns null for an empty shoot', () => {
    expect(lastCrop([])).toBeNull();
  });

  it('returns the most recent frame', () => {
    const crops = [crop('a', 0), crop('b', 500), crop('c', 1000)];
    expect(lastCrop(crops)?.dataUrl).toContain('c');
  });

  // Regression: the confirm crops used to be appended into selfieCrops and then
  // truncated by slice(0, 4). Once the liveness session had filled all four selfie
  // slots, every confirm frame was dropped and this call returned a session frame.
  it('keeps confirm frames that a full session selfie list would have discarded', () => {
    const sessionCrops = [crop('s0', 0), crop('s1', 500), crop('s2', 1000), crop('s3', 1500)];
    const confirmCrops = [crop('cf0', 16000), crop('cf1', 16500)];

    const confirm = lastCrop(confirmCrops);
    expect(confirm?.dataUrl).toContain('cf1');
    expect(confirm).not.toBe(lastCrop(sessionCrops));
  });
});

describe('canAttemptMatch', () => {
  it('allows a match when a confirm frame and a session anchor both exist', () => {
    expect(
      canAttemptMatch({ verdict: 'genuine', confirmCrop: crop('cf', 0), sessionAnchor: anchor }),
    ).toBe(true);
  });

  it('refuses when the confirm capture produced no frame', () => {
    expect(
      canAttemptMatch({ verdict: 'genuine', confirmCrop: null, sessionAnchor: anchor }),
    ).toBe(false);
  });

  it('refuses when the liveness session produced no embedding', () => {
    expect(
      canAttemptMatch({ verdict: 'genuine', confirmCrop: crop('cf', 0), sessionAnchor: null }),
    ).toBe(false);
  });

  it('refuses on a failed session even with both frames', () => {
    expect(
      canAttemptMatch({ verdict: 'fail', confirmCrop: crop('cf', 0), sessionAnchor: anchor }),
    ).toBe(false);
  });
});

describe('fallbackConfirmed', () => {
  it('credits a passing blink when the confirm shoot was empty', () => {
    expect(fallbackConfirmed('genuine', 'pass')).toBe(true);
  });

  it('never credits a failed session', () => {
    expect(fallbackConfirmed('fail', 'pass')).toBe(false);
  });

  it('never credits a spoofed session', () => {
    expect(fallbackConfirmed('spoof', 'pass')).toBe(false);
  });

  it('does not credit a missing blink', () => {
    expect(fallbackConfirmed('genuine', undefined)).toBe(false);
    expect(fallbackConfirmed('genuine', 'fail')).toBe(false);
  });
});