// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { CALL_NOTIF_TTL_MS, showPlanned, type RegistrationLike } from './callnotif';
import { asset, cleanup, navigate, precache, shellFile, type CacheLike, type CachesLike } from './core';
import { collectPrecache, buildId, PRECACHE_LAZY } from './buildPlugin';
import { cacheable, isNeverCached, route, runtimeCacheName, shellCacheName, staleCaches } from './routes';
import { parseKind, pickClient, pickLang, plan } from './text';

const O = 'https://chat.example.org';
const pre = new Set(['/manifest.webmanifest', '/icon.svg']);
const r = (url: string, extra: Partial<Parameters<typeof route>[0]> = {}) => route({ url: O + url, method: 'GET', mode: 'no-cors', hasRange: false, origin: O, precached: pre, ...extra });

describe('route decisions', () => {
  it('never touches /api, /ws, /healthz, sw.js, ranges, non-GET or cross-origin', () => {
    for (const p of ['/api/me', '/api/media/abc', '/api/push', '/ws', '/healthz', '/sw.js']) expect(r(p), p).toBe('bypass');
    expect(r('/api/media/x', { mode: 'navigate' })).toBe('bypass');
    expect(r('/assets/a-123.js', { hasRange: true })).toBe('bypass');
    expect(r('/assets/a-123.js', { method: 'POST' })).toBe('bypass');
    expect(route({ url: 'https://evil.test/assets/a.js', method: 'GET', mode: 'cors', hasRange: false, origin: O, precached: pre })).toBe('bypass');
    expect(r('/apix')).toBe('bypass'); // not matched by the /api prefix rule but also not cacheable
    expect(isNeverCached('/api')).toBe(true);
    expect(isNeverCached('/apple')).toBe(false);
  });
  it('navigations and hashed assets are served from the cache layer', () => {
    expect(r('/', { mode: 'navigate' })).toBe('navigate');
    expect(r('/c/123', { mode: 'navigate' })).toBe('navigate');
    expect(r('/setup', { mode: 'navigate' })).toBe('navigate');
    expect(r('/assets/Viewer-abc.js')).toBe('asset');
    expect(r('/manifest.webmanifest')).toBe('shell-file');
    expect(r('/random.png')).toBe('bypass');
  });
  it('only complete same-origin 200 responses are cacheable', () => {
    expect(cacheable(new Response('x', { status: 200 }))).toBe(false); // synthetic type "default"
    const basic = { status: 200, type: 'basic' } as Response;
    expect(cacheable(basic)).toBe(true);
    expect(cacheable({ status: 206, type: 'basic' } as Response)).toBe(false);
    expect(cacheable({ status: 200, type: 'opaque' } as Response)).toBe(false);
    expect(cacheable({ status: 404, type: 'basic' } as Response)).toBe(false);
  });
});

function fakeCaches(): CachesLike & { store: Map<string, Map<string, Response>> } {
  const store = new Map<string, Map<string, Response>>();
  const key = (r: string | Request) => new URL(typeof r === 'string' ? r : r.url, O).pathname;
  const mk = (n: string): CacheLike => {
    if (!store.has(n)) store.set(n, new Map());
    const m = store.get(n)!;
    return {
      async put(r, res) {
        m.set(key(r), res);
      },
      async match(r) {
        return m.get(key(r))?.clone();
      },
    };
  };
  return { store, open: async (n) => mk(n), keys: async () => [...store.keys()], delete: async (n) => store.delete(n) };
}
const basic = (body: string, status = 200): Response => {
  const res = new Response(body, { status });
  Object.defineProperty(res, 'type', { value: 'basic' });
  return res;
};

describe('cache logic', () => {
  const urls = ['/', '/assets/index-1.js', '/manifest.webmanifest'];
  it('precache stores the shell under /index.html and fails the install when any file fails', async () => {
    const c = fakeCaches();
    const seen: string[] = [];
    await precache(c, 'b1', urls, async (u) => {
      seen.push(String(u));
      return basic('x' + u);
    });
    expect([...c.store.get(shellCacheName('b1'))!.keys()].sort()).toEqual(['/assets/index-1.js', '/index.html', '/manifest.webmanifest']);
    await expect(precache(fakeCaches(), 'b2', urls, async (u) => (u === '/assets/index-1.js' ? basic('', 500) : basic('x')))).rejects.toThrow();
  });
  it('offline navigation returns the cached shell; unknown deep links too', async () => {
    const c = fakeCaches();
    await precache(c, 'b1', urls, async () => basic('<html>shell</html>'));
    const offline = async () => {
      throw new Error('offline');
    };
    const res = await navigate(c, 'b1', offline, new Request(O + '/c/some-chat'));
    expect(await res.text()).toBe('<html>shell</html>');
  });
  it('lazy assets are cached on first use, never failures or partial content', async () => {
    const c = fakeCaches();
    let n = 0;
    const net = async () => (++n, basic('chunk'));
    await asset(c, 'b1', net, new Request(O + '/assets/Viewer-1.js'));
    await asset(c, 'b1', net, new Request(O + '/assets/Viewer-1.js'));
    expect(n).toBe(1);
    await asset(c, 'b1', async () => basic('nope', 404), new Request(O + '/assets/Missing-1.js'));
    await asset(c, 'b1', async () => basic('part', 206), new Request(O + '/assets/Part-1.js'));
    expect([...c.store.get(runtimeCacheName('b1'))!.keys()]).toEqual(['/assets/Viewer-1.js']);
  });
  it('shell files are served from cache and refreshed in the background; offline without cache errors cleanly', async () => {
    const c = fakeCaches();
    await precache(c, 'b1', ['/', '/manifest.webmanifest'], async () => basic('old'));
    const bg: Promise<unknown>[] = [];
    const res = await shellFile(c, 'b1', async () => basic('new'), new Request(O + '/manifest.webmanifest'), (p) => bg.push(p));
    expect(await res.text()).toBe('old');
    await Promise.all(bg);
    expect(await (await shellFile(c, 'b1', async () => basic('x'), new Request(O + '/manifest.webmanifest'), () => undefined)).text()).toBe('new');
    const off = await shellFile(fakeCaches(), 'b9', async () => Promise.reject(new Error('offline')), new Request(O + '/icon.svg'), () => undefined);
    expect(off.type).toBe('error');
  });
  it('update flow: activation deletes the caches of other builds and keeps unrelated ones', async () => {
    const c = fakeCaches();
    for (const n of [shellCacheName('old'), runtimeCacheName('old'), shellCacheName('new'), runtimeCacheName('new'), 'other-app']) await c.open(n);
    expect(staleCaches([...c.store.keys()], 'new').sort()).toEqual(['rt-old', 'shell-old']);
    await cleanup(c, 'new');
    expect([...c.store.keys()].sort()).toEqual(['other-app', 'rt-new', 'shell-new']);
  });
  it('activation keeps the previous build (pages still open on it) and drops older ones', async () => {
    const c = fakeCaches();
    for (const n of [shellCacheName('v1'), runtimeCacheName('v1'), shellCacheName('v2'), runtimeCacheName('v2'), shellCacheName('v3'), 'other-app']) await c.open(n);
    expect(staleCaches([...c.store.keys()], 'v3', ['v2']).sort()).toEqual(['rt-v1', 'shell-v1']);
    await cleanup(c, 'v3', ['v2']);
    expect([...c.store.keys()].sort()).toEqual(['other-app', 'rt-v2', 'shell-v2', 'shell-v3']);
  });
  it('a lazy chunk of the previous build is still found after the switch (hashed files never change)', async () => {
    const c = fakeCaches();
    await (await c.open(runtimeCacheName('v2'))).put(O + '/assets/chunk-abc.js', basic('old chunk'));
    const net = vi.fn(async () => basic('from network'));
    const res = await asset(c, 'v3', net, new Request(O + '/assets/chunk-abc.js'));
    expect(await res.text()).toBe('old chunk');
    expect(net).not.toHaveBeenCalled();
  });
  it('a miss everywhere goes to the network and is stored for the current build only', async () => {
    const c = fakeCaches();
    const net = vi.fn(async () => basic('fresh'));
    await asset(c, 'v3', net, new Request(O + '/assets/new.js'));
    expect(net).toHaveBeenCalledOnce();
    expect(await (await (await c.open(runtimeCacheName('v3'))).match(O + '/assets/new.js'))?.text()).toBe('fresh');
  });
});

describe('precache list', () => {
  it('contains the html references and their static import closure', () => {
    const chunks = {
      'assets/index-a.js': { type: 'chunk' as const, fileName: 'assets/index-a.js', imports: ['assets/vendor-b.js'] },
      'assets/vendor-b.js': { type: 'chunk' as const, fileName: 'assets/vendor-b.js', imports: [] },
      'assets/Lazy-c.js': { type: 'chunk' as const, fileName: 'assets/Lazy-c.js', imports: [] },
    };
    const html = '<script type="module" src="/assets/index-a.js"></script><link rel="stylesheet" href="/assets/index-a.css">';
    const l = collectPrecache(html, chunks, ['/manifest.webmanifest']);
    expect(l).toEqual(['/', '/assets/index-a.css', '/assets/index-a.js', '/assets/vendor-b.js', '/manifest.webmanifest']);
    // lazy screens join the precache, the heavy opus fallback does not
    const l2 = collectPrecache(html, chunks, [], ['assets/Lazy-c.js', 'assets/opus-decoder-d.js', 'assets/opusFallback-e.js']);
    expect(l2).toContain('/assets/Lazy-c.js');
    expect(l2.some((u) => /opus/.test(u))).toBe(false);
    expect(['assets/a.js', 'assets/a.css', 'assets/roboto-flex-latin-wght-Dk3.woff2'].every((k) => PRECACHE_LAZY.test(k))).toBe(true);
    expect(PRECACHE_LAZY.test('assets/a.js.map')).toBe(false);
    expect(buildId(l, html)).toMatch(/^[0-9a-f]{12}$/);
    expect(buildId(l, html + 'x')).not.toBe(buildId(l, html));
  });
});

describe('notification text', () => {
  it('picks language from the stored setting, then the browser, then English', () => {
    expect(pickLang('ru', 'en-US')).toBe('ru');
    expect(pickLang(null, 'uk-UA')).toBe('uk');
    expect(pickLang('xx', 'de')).toBe('en');
    expect(pickLang(undefined, undefined)).toBe('en');
  });
  it('payload parsing is total: anything unexpected is a message', () => {
    expect(parseKind('{"t":"c"}')).toBe('c');
    expect(parseKind('{"t":"m"}')).toBe('m');
    for (const bad of ['', 'nope', '{"t":5}', 'null', '[]', null, undefined]) expect(parseKind(bad as string)).toBe('m');
  });
  it('plans are generic, localised, collapse by tag and never renotify', () => {
    const m = plan('m', 'ru');
    const c = plan('c', 'uk');
    expect(m.title).toBe('Новое сообщение');
    expect(c.title).toBe('Вхідний дзвінок');
    expect(plan('m', 'en').title).toBe('New message');
    expect(plan('c', 'en').title).toBe('Incoming call');
    expect(m.options.tag).toBe(plan('m', 'en').options.tag); // same tag in every language: repeats collapse
    expect(m.options.tag).not.toBe(c.options.tag);
    expect(m.options.renotify).toBe(false);
    expect(c.options.renotify).toBe(true); // a second call re-alerts instead of silently replacing the first
    expect(c.options.requireInteraction).toBe(true);
    expect(JSON.stringify(m)).not.toMatch(/chat[-_ ]?id|user/i);
  });
  it('click prefers an existing window of this origin', () => {
    const list = [{ url: 'https://other.test/' }, { url: O + '/c/1' }];
    expect(pickClient(list, O)).toBe(list[1]);
    expect(pickClient([], O)).toBeUndefined();
  });
});

/** A registration that keeps shown notifications by tag, like a browser (same tag replaces). */
function fakeReg() {
  const shown: { tag: string; title: string; data: { at?: number }; closed: boolean; close(): void }[] = [];
  const reg: RegistrationLike = {
    showNotification: async (title, o) => {
      const tag = String(o?.tag);
      for (const n of shown) if (n.tag === tag) n.closed = true;
      const n = { tag, title, data: (o?.data ?? {}) as { at?: number }, closed: false, close() { n.closed = true; } };
      shown.push(n);
    },
    getNotifications: async (o) => shown.filter((n) => !n.closed && (!o?.tag || n.tag === o.tag)),
  };
  return { reg, shown };
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('call notification lifetime (service worker)', () => {
  it('closes the call notification about 45 s after showing it', async () => {
    vi.useFakeTimers();
    try {
      const { reg, shown } = fakeReg();
      const p = showPlanned(reg, plan('c', 'en'), Date.now, sleep);
      await vi.advanceTimersByTimeAsync(CALL_NOTIF_TTL_MS - 1000);
      expect(shown.filter((n) => !n.closed)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1001);
      await p;
      expect(shown.filter((n) => !n.closed)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an older timer never closes the notification of a newer call; messages are never closed', async () => {
    vi.useFakeTimers();
    try {
      const { reg, shown } = fakeReg();
      const first = showPlanned(reg, plan('c', 'en'), Date.now, sleep);
      await vi.advanceTimersByTimeAsync(20_000);
      const second = showPlanned(reg, plan('c', 'en'), Date.now, sleep);
      await vi.advanceTimersByTimeAsync(1);
      await showPlanned(reg, plan('m', 'en'), Date.now, sleep);
      await vi.advanceTimersByTimeAsync(CALL_NOTIF_TTL_MS - 20_000);
      await first;
      expect(shown.filter((n) => !n.closed).map((n) => n.tag).sort()).toEqual(['chat-c', 'chat-m']); // the second call is 25 s old
      await vi.advanceTimersByTimeAsync(20_000);
      await second;
      expect(shown.filter((n) => !n.closed).map((n) => n.tag)).toEqual(['chat-m']);
    } finally {
      vi.useRealTimers();
    }
  });
});
