/** Pure request routing for the service worker. No caching of /api, /ws, ranges, non-GET or cross-origin. */
export type Route = 'bypass' | 'navigate' | 'asset' | 'shell-file';

export interface ReqInfo {
  url: string;
  method: string;
  mode: string; // Request.mode
  hasRange: boolean;
  origin: string; // self.location.origin
  precached: ReadonlySet<string>; // pathnames of precached non-asset files
}

const NEVER = ['/api', '/ws', '/healthz'];

export function isNeverCached(pathname: string): boolean {
  return NEVER.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

export function route(r: ReqInfo): Route {
  if (r.method !== 'GET' || r.hasRange) return 'bypass';
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return 'bypass';
  }
  if (u.origin !== r.origin || (u.protocol !== 'https:' && u.protocol !== 'http:')) return 'bypass';
  if (isNeverCached(u.pathname) || u.pathname === '/sw.js') return 'bypass';
  if (r.mode === 'navigate') return 'navigate';
  if (u.pathname.startsWith('/assets/')) return 'asset';
  if (r.precached.has(u.pathname)) return 'shell-file';
  return 'bypass';
}

export const SHELL_KEY = '/index.html';
export const shellCacheName = (build: string): string => `shell-${build}`;
export const runtimeCacheName = (build: string): string => `rt-${build}`;
export const isOurCache = (name: string): boolean => name.startsWith('shell-') || name.startsWith('rt-');
/** Caches to delete: ours, not of this build and not of a build in `keep` (the previous one: pages still open on it load their lazy chunks from it). */
export const staleCaches = (names: readonly string[], build: string, keep: readonly string[] = []): string[] =>
  names.filter((n) => isOurCache(n) && ![build, ...keep].some((b) => n === shellCacheName(b) || n === runtimeCacheName(b)));

/** Only successful, same-origin, complete responses are stored (never 206/opaque/errors). */
export const cacheable = (res: Response): boolean => res.status === 200 && res.type === 'basic';
