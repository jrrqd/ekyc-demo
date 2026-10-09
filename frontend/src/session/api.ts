/**
 * Where the API lives, relative to the site base.
 *
 * The app is served under Vite's `base` (`/liveness/` in production) and the
 * API is mounted at `<base>/api`. Hardcoding `/api` breaks in production: the
 * request leaves the `/liveness/` prefix, falls into nginx's `location /`, and
 * gets redirected to a different co-tenant app on the same host.
 *
 * `import.meta.env.BASE_URL` is substituted at build time from the same `base`
 * that controls asset URLs, so the two can never drift.
 */
const BASE: string = import.meta.env.BASE_URL;

/** Joins a path onto the site base. `/api/sessions` -> `/liveness/api/sessions`. */
export function apiUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${BASE.replace(/\/$/, '')}${suffix}`;
}

export function apiSessionsUrl(): string {
  return apiUrl('/api/sessions');
}

export function apiSessionUrl(sessionId: string): string {
  return `${apiSessionsUrl()}/${encodeURIComponent(sessionId)}`;
}

/**
 * A results path looks like `<base>/s/<id>`. Returns the raw id when the path
 * is a results route, even if the id is malformed.
 *
 * Returning the id rather than null on a malformed id is deliberate: a bad id
 * must render "not found", not silently fall through to the live camera app,
 * which reads as a broken page. Callers validate with `isValidSessionId`.
 */
export function sessionIdFromPath(pathname: string): string | null {
  return segmentFromPath(pathname, '/s/');
}

/** Visitor case page: `<base>/case/<token>`. */
export function caseTokenFromPath(pathname: string): string | null {
  return segmentFromPath(pathname, '/case/');
}

/** True when the path is the reviewer console (`<base>/review` or deeper). */
export function isReviewPath(pathname: string): boolean {
  const base = BASE.replace(/\/$/, '');
  return (
    pathname === `${base}/review` ||
    pathname.startsWith(`${base}/review/`) ||
    pathname === '/review' ||
    pathname.startsWith('/review/')
  );
}

function segmentFromPath(pathname: string, marker: string): string | null {
  const at = pathname.indexOf(marker);
  if (at === -1) return null;
  const id = pathname.slice(at + marker.length).replace(/^\/+|\/+$/g, '');
  // Reject further path segments so /case/foo/bar is not treated as a token.
  if (id.includes('/')) return id.split('/')[0] || null;
  return id.length > 0 ? id : null;
}

/**
 * Ids the app generates are `s_<base36>_<base36>`. Anything outside a narrow
 * charset is rejected so a crafted URL cannot become an arbitrary API call.
 */
export function isValidSessionId(id: string): boolean {
  return /^s_[A-Za-z0-9_-]{1,64}$/.test(id);
}
