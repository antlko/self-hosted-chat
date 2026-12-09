/** Which build this page is, and what the server says is current (GET /version.json, never cached). */
export const APP_BUILD: string = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : 'dev';
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

/** "v1.7.0 (a1b2c3d4)", or just the short build id for a development / untagged build. */
export function versionLabel(version = APP_VERSION, build = APP_BUILD): string {
  const short = build.slice(0, 8);
  return version && version !== 'dev' ? `${version} (${short})` : short;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The build id the server serves right now, or null when it cannot be read (offline, error, not JSON). A random query defeats any shared
 * cache that ignores `no-store`, `cache: 'no-store'` defeats the browser's own. Credentials are not sent.
 */
export async function fetchServerBuild(fetchFn: Fetch = (u, i) => fetch(u, i), timeoutMs = 8000): Promise<string | null> {
  const ctl = typeof AbortController === 'function' ? new AbortController() : undefined;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : undefined;
  try {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const res = await fetchFn(`/version.json?n=${nonce}`, { cache: 'no-store', credentials: 'omit', signal: ctl?.signal });
    if (!res.ok) return null;
    const j = (await res.json()) as { build?: unknown };
    return typeof j.build === 'string' && j.build ? j.build : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
