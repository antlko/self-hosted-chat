/**
 * Service worker (handwritten, no Workbox). Built by Vite as a classic script at /sw.js (see buildPlugin.ts) with the precache
 * list of the build injected. Responsibilities: offline app shell, lazy-chunk cache, Web Push display, notification click.
 * Never caches /api, /ws, ranges or media. Update flow: a new worker WAITS; the page offers "Update" and sends SKIP_WAITING.
 */
import { asset, cleanup, navigate, precache, shellFile, type CachesLike } from './core';
import { kvGet } from './kv';
import { route } from './routes';
import { parseKind, pickClient, pickLang, plan } from './text';
import type { FetchEventLike, NotificationEventLike, PushEventLike, ExtendableEventLike, SwScope } from './types';

declare const __PRECACHE__: string[];
declare const __BUILD_ID__: string;

const sw = self as unknown as SwScope;
const BUILD = __BUILD_ID__;
const PRECACHED_FILES = new Set(__PRECACHE__.filter((u) => !u.startsWith('/assets/') && u !== '/'));
const cs = caches as unknown as CachesLike;
const f = (r: string | Request, i?: RequestInit): Promise<Response> => fetch(r, i);

sw.addEventListener('install', (e: ExtendableEventLike) => {
  e.waitUntil(precache(cs, BUILD, __PRECACHE__, f)); // no skipWaiting here: the page decides when to switch
});

sw.addEventListener('activate', (e: ExtendableEventLike) => {
  e.waitUntil(cleanup(cs, BUILD).then(() => sw.clients.claim()));
});

sw.addEventListener('message', (e: { data?: { type?: string } }) => {
  if (e.data?.type === 'SKIP_WAITING') void sw.skipWaiting();
});

sw.addEventListener('fetch', (e: FetchEventLike) => {
  const r = e.request;
  const kind = route({ url: r.url, method: r.method, mode: r.mode, hasRange: r.headers.has('range'), origin: sw.location.origin, precached: PRECACHED_FILES });
  if (kind === 'bypass') return; // the browser handles it: network only
  if (kind === 'navigate') e.respondWith(navigate(cs, BUILD, f, r));
  else if (kind === 'asset') e.respondWith(asset(cs, BUILD, f, r));
  else e.respondWith(shellFile(cs, BUILD, f, r, (p) => e.waitUntil(p)));
});

async function onPush(e: PushEventLike): Promise<void> {
  const kind = parseKind(e.data ? e.data.text() : null);
  const lang = pickLang(await kvGet('lang'), (self as unknown as { navigator: Navigator }).navigator.language);
  const p = plan(kind, lang);
  // Browsers (Safari especially) require every push to show something: always notify; the tag collapses repeats.
  await sw.registration.showNotification(p.title, p.options);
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
