import { describe, it, expect } from 'vitest';
import { ocrErrorMessage } from '../ocr';

describe('ocrErrorMessage', () => {
  it('never forwards raw upstream text', () => {
    const msg = ocrErrorMessage(502, '{"detail":"MiniMax returned empty content"}');
    expect(msg.toLowerCase()).not.toContain('minimax');
    expect(msg).toMatch(/could not read your ID/i);
  });

  it('maps ocr_timeout to a timeout message', () => {
    const msg = ocrErrorMessage(504, 'ocr_timeout');
    expect(msg.toLowerCase()).not.toContain('minimax');
    expect(msg).toMatch(/took too long/i);
  });

  it('maps rate limit', () => {
    expect(ocrErrorMessage(429, 'rate limit')).toMatch(/too many/i);
  });
});
