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
 * Extracts a shareable session id from a results URL, or null when the current
 * path is not one. Tolerates the base being present or absent.
 */
export function sessionIdFromPath(pathname: string): string | null {
  const marker = '/s/';
  const at = pathname.indexOf(marker);
  if (at === -1) return null;

  const id = pathname.slice(at + marker.length).replace(/^\/+|\/+$/g, '');
  // Session ids look like s_<base36>_<base36>. Reject anything else so a stray
  // URL path can never turn into an arbitrary API call.
  return /^s_[A-Za-z0-9]+_[A-Za-z0-9]+$/.test(id) ? id : null;
}
