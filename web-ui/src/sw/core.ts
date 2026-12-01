/** Cache logic with injected dependencies so it is unit-testable without a worker. */
import { SHELL_KEY, cacheable, isOurCache, runtimeCacheName, shellCacheName, staleCaches } from './routes';

export interface CacheLike {
  put(req: string | Request, res: Response): Promise<void>;
  match(req: string | Request): Promise<Response | undefined>;
}
export interface CachesLike {
  open(name: string): Promise<CacheLike>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}
export type Fetcher = (req: string | Request, init?: RequestInit) => Promise<Response>;

/** Downloads every precache URL fresh (bypassing the HTTP cache) into the versioned cache; any failure rejects (install fails, old SW stays). */
export async function precache(caches: CachesLike, build: string, urls: readonly string[], fetcher: Fetcher): Promise<void> {
  const cache = await caches.open(shellCacheName(build));
  await Promise.all(
    urls.map(async (u) => {
      const res = await fetcher(u === '/' ? SHELL_KEY : u, { cache: 'reload' });
      if (!res.ok) throw new Error(`precache ${u}: ${res.status}`);
      await cache.put(u === '/' ? SHELL_KEY : u, res);
    }),
  );
}

/** Deletes caches of other builds, except the builds in `keep`. */
export async function cleanup(caches: CachesLike, build: string, keep: readonly string[] = []): Promise<string[]> {
  const stale = staleCaches(await caches.keys(), build, keep);
  await Promise.all(stale.map((n) => caches.delete(n)));
  return stale;
}

async function lookup(caches: CachesLike, build: string, key: string | Request): Promise<Response | undefined> {
  return (await (await caches.open(shellCacheName(build))).match(key)) ?? (await (await caches.open(runtimeCacheName(build))).match(key));
}

/** App shell for navigations: cached index.html first (instant, works offline); network only if the cache was lost. */
export async function navigate(caches: CachesLike, build: string, fetcher: Fetcher, req: Request): Promise<Response> {
  const hit = await lookup(caches, build, SHELL_KEY);
  if (hit) return hit;
  return fetcher(req);
}

/** Hashed files never change, so any build's copy is right: a page still running the previous build keeps finding its lazy chunks. */
async function lookupAnyBuild(caches: CachesLike, req: Request): Promise<Response | undefined> {
  for (const n of await caches.keys()) {
    if (!isOurCache(n)) continue;
    const hit = await (await caches.open(n)).match(req);
    if (hit) return hit;
  }
  return undefined;
}

/** Hashed assets are immutable: cache first, store on first use (lazy chunks), never store failures or partial content. */
export async function asset(caches: CachesLike, build: string, fetcher: Fetcher, req: Request): Promise<Response> {
  const hit = (await lookup(caches, build, req)) ?? (await lookupAnyBuild(caches, req));
  if (hit) return hit;
  const res = await fetcher(req);
  if (cacheable(res)) await (await caches.open(runtimeCacheName(build))).put(req, res.clone());
  return res;
}

/** Non-hashed precached files (manifest, icons): serve cached, refresh in the background. */
export async function shellFile(caches: CachesLike, build: string, fetcher: Fetcher, req: Request, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  const hit = await lookup(caches, build, req);
  const refresh = fetcher(req)
    .then(async (res) => {
      if (cacheable(res)) await (await caches.open(shellCacheName(build))).put(req, res.clone());
      return res;
    })
    .catch(() => undefined);
  if (hit) {
    waitUntil(refresh);
    return hit;
  }
  return (await refresh) ?? Response.error();
}
