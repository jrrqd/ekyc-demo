import { describe, it, expect } from 'vitest';
import { sessionIdFromPath, isValidSessionId, apiUrl, apiSessionsUrl } from '../api';

// import.meta.env.BASE_URL is '/liveness/' in this project.

describe('sessionIdFromPath', () => {
  it('extracts the id from a base-prefixed results path', () => {
    expect(sessionIdFromPath('/liveness/s/s_abc_xyz')).toBe('s_abc_xyz');
  });

  it('extracts the id from a root-served results path', () => {
    expect(sessionIdFromPath('/s/s_abc_xyz')).toBe('s_abc_xyz');
  });

  it('ignores a trailing slash', () => {
    expect(sessionIdFromPath('/liveness/s/s_abc_xyz/')).toBe('s_abc_xyz');
  });

  it('returns null when the path is not a results route', () => {
    expect(sessionIdFromPath('/liveness/')).toBeNull();
    expect(sessionIdFromPath('/')).toBeNull();
  });

  it('returns the raw id even when malformed, so callers can render not-found', () => {
    // A bad id must NOT be silently treated as "not a results page", which
    // previously dropped the visitor onto the live camera app.
    expect(sessionIdFromPath('/liveness/s/s_deploy2')).toBe('s_deploy2');
    expect(sessionIdFromPath('/liveness/s/nonsense')).toBe('nonsense');
  });

  it('returns null for a results path with no id', () => {
    expect(sessionIdFromPath('/liveness/s/')).toBeNull();
  });
});

describe('isValidSessionId', () => {
  it('accepts the id shape the app generates', () => {
    expect(isValidSessionId('s_mabc123_xyz789')).toBe(true);
    expect(isValidSessionId('s_1_2')).toBe(true);
  });

  it('accepts ids without the second underscore segment', () => {
    // These exist in the database from earlier manual testing.
    expect(isValidSessionId('s_deploy2')).toBe(true);
  });

  it('rejects ids that could turn a URL into an arbitrary API path', () => {
    expect(isValidSessionId('../../api/sessions')).toBe(false);
    expect(isValidSessionId('s_abc/../def')).toBe(false);
    expect(isValidSessionId('s_a b')).toBe(false);
    expect(isValidSessionId('s_' + 'x'.repeat(200))).toBe(false);
  });
});

describe('api url building', () => {
  it('prefixes paths with the site base', () => {
    expect(apiUrl('/api/sessions')).toBe('/liveness/api/sessions');
    expect(apiSessionsUrl()).toBe('/liveness/api/sessions');
  });
});
