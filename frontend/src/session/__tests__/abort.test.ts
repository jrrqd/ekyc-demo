import { describe, it, expect } from 'vitest';
import { ABORT_MESSAGES, abortMessage } from '../constants';

describe('abortMessage', () => {
  it('explains each reason the capture view can abort', () => {
    for (const reason of ['no_face_acquired', 'camera_disconnected', 'camera_black_frames']) {
      expect(abortMessage(reason)).toBe(ABORT_MESSAGES[reason]);
      expect(abortMessage(reason).length).toBeGreaterThan(20);
    }
  });

  it('never returns an empty message for an unknown reason', () => {
    expect(abortMessage('something_new')).toBe('The session ended before it started.');
    expect(abortMessage('').length).toBeGreaterThan(0);
  });

  it('has a distinct message per reason, so the user can tell them apart', () => {
    const msgs = Object.values(ABORT_MESSAGES);
    expect(new Set(msgs).size).toBe(msgs.length);
  });
});
