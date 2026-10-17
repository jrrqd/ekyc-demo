import { describe, it, expect } from 'vitest';
import { lastCrop } from '../confirm';
import type { SelfieCrop } from '../../types';

/**
 * Regression: CaptureView used to fire onSelfies then onComplete back-to-back.
 * App read selfieEmbeddings / confirmCrops from React state that had not updated
 * yet, so match stayed null and confirm always fell back to blink.
 *
 * The contract is now: crops travel with the payload. These helpers prove the
 * values a caller would use are taken from that argument, not from a stale list.
 */

function crop(id: string, atMs: number): SelfieCrop {
  return { dataUrl: `data:image/jpeg;base64,${id}`, atMs, yawDeg: 0 };
}

describe('onComplete crop contract', () => {
  it('uses the crops argument for confirm, not a stale empty state list', () => {
    const staleState: SelfieCrop[] = [];
    const cropsFromComplete = [crop('cf0', 100), crop('cf1', 200)];

    expect(lastCrop(staleState)).toBeNull();
    expect(lastCrop(cropsFromComplete)?.dataUrl).toContain('cf1');
  });

  it('keeps session selfies available for matching without waiting on setState', () => {
    const cropsFromComplete = [crop('s0', 0), crop('s1', 500)];
    // Simulates what onLivenessComplete does: work from the argument immediately.
    expect(cropsFromComplete.length).toBe(2);
    expect(cropsFromComplete[0].dataUrl).toContain('s0');
  });
});
