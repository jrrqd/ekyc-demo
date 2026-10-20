import { describe, it, expect } from 'vitest';
import { OCR_MAX_BYTES, OCR_MAX_EDGE, fitWithin, shrinkDataUrl } from '../imagePrep';

describe('OCR image budget', () => {
  it('caps a large camera frame at the OCR edge', () => {
    const fitted = fitWithin(4032, 3024, OCR_MAX_EDGE);
    expect(Math.max(fitted.width, fitted.height)).toBeLessThanOrEqual(OCR_MAX_EDGE);
    expect(fitted.width).toBe(1024);
    expect(fitted.height).toBe(768);
  });

  it('shrinks a data URL under the OCR byte budget', () => {
    // High quality is far over the cap; each step drops until it fits.
    const encode = (quality: number) => 'x'.repeat(quality > 0.7 ? 900_000 : 100_000);
    const dataUrl = shrinkDataUrl(encode, OCR_MAX_BYTES);
    expect(dataUrl.length).toBeLessThanOrEqual(OCR_MAX_BYTES * 1.37);
  });
});
