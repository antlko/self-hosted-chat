/**
 * Service worker (handwritten, no Workbox). Built by Vite as a classic script at /sw.js (see buildPlugin.ts) with the precache
 * list of the build injected. Responsibilities: offline app shell, lazy-chunk cache, Web Push display, notification click.
 * Never caches /api, /ws, ranges or media. Update flow: a new worker activates ITSELF as soon as its precache is complete (no page
 * cooperation, so a broken page cannot block its own fix); the open page reloads at a safe moment (see pwa/updater.ts).
 */
import { asset, cleanup, navigate, precache, shellFile, type CachesLike } from './core';
import { showPlanned } from './callnotif';
import { DL_OPEN, handleDownload, openDownload } from './download';
import { FORCE_UPDATE_MSG, shouldAnnounce } from './force';
import { kvGet, kvSet } from './kv';
import { route } from './routes';
import { parseKind, pickClient, pickLang, plan } from './text';
import type { FetchEventLike, NotificationEventLike, PushEventLike, ExtendableEventLike, SwScope } from './types';

declare const __PRECACHE__: string[];
declare const __BUILD_ID__: string;
declare const __APP_BUILD__: string;
/** Written in front of this file by the server when FORCE_UPDATE=on (backend/internal/webui); absent otherwise. */
declare const __FORCE_UPDATE__: boolean | undefined;

const STALLED = Symbol('kv stalled');
const KV_MS = 2000;
const sw = self as unknown as SwScope;
const BUILD = __BUILD_ID__;
const PRECACHED_FILES = new Set(__PRECACHE__.filter((u) => !u.startsWith('/assets/') && u !== '/'));
const cs = caches as unknown as CachesLike;
const f = (r: string | Request, i?: RequestInit): Promise<Response> => fetch(r, i);

sw.addEventListener('install', (e: ExtendableEventLike) => {
  // Only a complete precache may take over (a failed one rejects: the old worker stays and the browser retries at its next check),
  // then activate at once: an update must never wait for a page that may itself be the broken part.
  e.waitUntil(precache(cs, BUILD, __PRECACHE__, f).then(() => sw.skipWaiting()));
});

sw.addEventListener('activate', (e: ExtendableEventLike) => {
  e.waitUntil(
    (async () => {
      // keep the previous build's caches for now: pages still open on it load their lazy chunks from there until they reload.
      // IndexedDB can stall (blocked upgrade, aborted transaction): bounded, and a stall only skips the cleanup (never deletes more).
      const within = <T>(p: Promise<T>): Promise<T | typeof STALLED> => Promise.race([p, new Promise<typeof STALLED>((r) => setTimeout(() => r(STALLED), KV_MS))]);
      const seen = { prev: STALLED as unknown }; // the build this worker replaced (STALLED: unknown)
      try {
        const prev = await within(kvGet('build'));
        seen.prev = prev;
        if (prev !== STALLED) {
          await cleanup(cs, BUILD, prev && prev !== BUILD ? [prev] : []);
          await within(kvSet('build', BUILD));
        }
      } finally {
        await sw.clients.claim();
      }
      if (seen.prev !== STALLED && shouldAnnounce(typeof __FORCE_UPDATE__ === 'undefined' ? undefined : __FORCE_UPDATE__, seen.prev, BUILD)) await notifyWindows(FORCE_UPDATE_MSG, { build: __APP_BUILD__ });
    })(),
  );
});

// Pages of older builds (manual update flow) still ask a waiting worker to activate.
sw.addEventListener('message', (e: { data?: { type?: string }; ports?: { postMessage(m: unknown): void }[] }) => {
  if (e.data?.type === 'SKIP_WAITING') void sw.skipWaiting();
  // the page asks which app build this worker belongs to (pwa/checker.ts): tells "the worker already moved, reload" from "stale cache in front"
  if (e.data?.type === 'GET_BUILD') e.ports?.[0]?.postMessage({ build: __APP_BUILD__ });
  // a page announces a streamed download (sw/download.ts)
  const d = e.data as { type?: string; id?: string; name?: string; size?: number } | undefined;
  if (d?.type === DL_OPEN && e.ports?.[0]) {
    if (!openDownload(String(d.id), String(d.name ?? ''), Number(d.size), e.ports[0] as never)) e.ports[0].postMessage({ t: 'refused' });
  }
});

sw.addEventListener('fetch', (e: FetchEventLike) => {
  const r = e.request;
  if (r.method === 'GET') {
    // a streamed download the page registered (never cached, never offline)
    const u = new URL(r.url);
    if (u.origin === sw.location.origin && u.pathname.startsWith('/_dl/')) {
      const res = handleDownload(u);
      if (res) return e.respondWith(res);
    }
  }
  const kind = route({ url: r.url, method: r.method, mode: r.mode, hasRange: r.headers.has('range'), origin: sw.location.origin, precached: PRECACHED_FILES });
  if (kind === 'bypass') return; // the browser handles it: network only
  if (kind === 'navigate') e.respondWith(navigate(cs, BUILD, f, r));
  else if (kind === 'asset') e.respondWith(asset(cs, BUILD, f, r));
  else e.respondWith(shellFile(cs, BUILD, f, r, (p) => e.waitUntil(p)));
});

const CALL_PUSH_MSG = 'call-push'; // keep equal to api/env.ts (the worker bundle imports nothing from the page)

async function notifyWindows(type: string, extra: Record<string, string> = {}): Promise<void> {
  try {
    for (const w of await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })) w.postMessage({ type, ...extra });
  } catch {
    /* no windows or the worker is going away */
  }
}

async function onPush(e: PushEventLike): Promise<void> {
  const kind = parseKind(e.data ? e.data.text() : null);
  const lang = pickLang(await kvGet('lang'), (self as unknown as { navigator: Navigator }).navigator.language);
  const p = plan(kind, lang);
  // A call push means the page's socket missed the ring: tell open windows so they reconnect at once (api/env.ts CALL_PUSH_MSG).
  if (kind === 'c') void notifyWindows(CALL_PUSH_MSG);
  // Browsers (Safari especially) require every push to show something: always notify; the tag collapses repeats.
  await showPlanned(sw.registration, p, Date.now, (ms) => new Promise((r) => setTimeout(r, ms)));
  if (kind === 'm') {
    try {
      await (self as unknown as { navigator: { setAppBadge?: () => Promise<void> } }).navigator.setAppBadge?.();
    } catch {
      /* badge unsupported */
    }
  }
}

sw.addEventListener('push', (e: PushEventLike) => e.waitUntil(onPush(e)));

sw.addEventListener('notificationclick', (e: NotificationEventLike) => {
  e.notification.close();
  const t = (e.notification.data as { t?: string } | undefined)?.t === 'c' ? 'c' : 'm';
  e.waitUntil(
    (async () => {
      const wins = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const w = pickClient(wins, sw.location.origin);
      if (w) {
        w.postMessage({ type: 'notification-click', t });
        await w.focus?.();
      } else await sw.clients.openWindow('/');
    })(),
  );
});

// The push service rotated/expired the subscription: re-subscribe with the same key and tell the server (cookie auth, same origin).
sw.addEventListener('pushsubscriptionchange', (e: ExtendableEventLike & { oldSubscription?: { options?: { applicationServerKey?: ArrayBuffer | null } } }) => {
  e.waitUntil(
    (async () => {
      const key = e.oldSubscription?.options?.applicationServerKey;
      if (!key) return;
      const sub = (await sw.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON();
      await fetch('/api/push', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub) });
    })().catch(() => undefined),
  );
});
