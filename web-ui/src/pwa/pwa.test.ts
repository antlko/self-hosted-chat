import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttention, titleFor, totalUnread } from './badge';
import { initInstall, installPrompt, promptInstall } from './install';
import { b64urlToBytes, disablePush, enablePush, readState } from './push';

describe('badge and title', () => {
  it('counts only positive unread numbers', () => {
    expect(totalUnread([{ unread: 2 }, { unread: 0 }, { unread: 1 }])).toBe(3);
    expect(totalUnread([])).toBe(0);
    expect(titleFor('Chat', 3)).toBe('(3) Chat');
    expect(titleFor('Chat', 150)).toBe('(99+) Chat');
    expect(titleFor('Chat', 0)).toBe('Chat');
  });
  it('title counter and badge only while hidden; cleared when visible', () => {
    const doc = { visibilityState: 'hidden' as DocumentVisibilityState, title: 'Chat' };
    const nav = { setAppBadge: vi.fn(async () => undefined), clearAppBadge: vi.fn(async () => undefined) };
    const a = createAttention(doc, nav, 'Chat');
    a.update(3);
    expect(doc.title).toBe('(3) Chat');
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(3);
    doc.visibilityState = 'visible';
    a.visibilityChanged();
    expect(doc.title).toBe('Chat');
    expect(nav.clearAppBadge).toHaveBeenCalled();
    a.update(5); // visible: unread is shown in the app itself
    expect(doc.title).toBe('Chat');
    doc.visibilityState = 'hidden';
    a.update(0);
    expect(doc.title).toBe('Chat');
    expect(nav.clearAppBadge).toHaveBeenCalledTimes(3);
  });
  it('works without the Badging API', () => {
    const doc = { visibilityState: 'hidden' as DocumentVisibilityState, title: 'Chat' };
    expect(() => createAttention(doc, {}, 'Chat').update(2)).not.toThrow();
    expect(doc.title).toBe('(2) Chat');
  });
});

describe('install prompt', () => {
  it('captures beforeinstallprompt without showing it; one use; cleared on appinstalled', async () => {
    const t = new EventTarget();
    initInstall(t as unknown as Window);
    const ev = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: vi.fn(async () => undefined), userChoice: Promise.resolve({ outcome: 'accepted' as const }) });
    t.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(installPrompt.value).toBe(ev);
    expect(await promptInstall()).toBe(true);
    expect(ev.prompt).toHaveBeenCalledOnce();
    expect(installPrompt.value).toBeNull();
    expect(await promptInstall()).toBe(false);
    t.dispatchEvent(ev);
    t.dispatchEvent(new Event('appinstalled'));
    expect(installPrompt.value).toBeNull();
  });
});

function stubBrowser(o: { ua?: string; standalone?: boolean; perm?: NotificationPermission; push?: boolean; sw?: boolean; subscribe?: () => Promise<unknown>; sub?: unknown }) {
  const reg: { pushManager: unknown } = { pushManager: { getSubscription: async () => o.sub ?? null, subscribe: o.subscribe ?? (async () => fakeSub) } };
  const fakeSub = { toJSON: () => ({ endpoint: 'https://push.example/x', keys: { p256dh: 'a', auth: 'b' } }), unsubscribe: vi.fn(async () => true) };
  vi.stubGlobal('navigator', {
    userAgent: o.ua ?? 'Mozilla/5.0 (X11; Linux) Chrome/130',
    maxTouchPoints: 0,
    standalone: o.standalone,
    ...(o.sw === false ? {} : { serviceWorker: { getRegistration: async () => reg, ready: Promise.resolve(reg) } }),
  });
  if (o.push === false) delete (window as { PushManager?: unknown }).PushManager;
  else vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', Object.assign(function () {}, { permission: o.perm ?? 'default', requestPermission: vi.fn(async () => o.perm ?? 'granted') }));
  return { fakeSub, reg };
}

describe('push client states', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());
  it('iOS in a browser tab needs the app installed', async () => {
    stubBrowser({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', standalone: false, push: false });
    expect(await readState()).toBe('ios-install');
  });
  it('unsupported when the Push API is missing', async () => {
    stubBrowser({ push: false });
    delete (window as { PushManager?: unknown }).PushManager;
    expect(await readState()).toBe('unsupported');
  });
  it('blocked when permission was denied; off by default; on with a subscription', async () => {
    stubBrowser({ perm: 'denied' });
    expect(await readState()).toBe('blocked');
    stubBrowser({ perm: 'default' });
    expect(await readState()).toBe('off');
    stubBrowser({ perm: 'granted', sub: {} });
    expect(await readState()).toBe('on');
    stubBrowser({ perm: 'granted' });
    expect(await readState()).toBe('off');
  });
  it('enable: permission denied -> blocked, nothing subscribed or sent', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const s = stubBrowser({ perm: 'denied' });
    expect(await enablePush()).toBe('blocked');
    expect(f).not.toHaveBeenCalled();
    expect(s.fakeSub.unsubscribe).not.toHaveBeenCalled();
  });
  it('enable: granted -> key, subscribe, PUT -> on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => {
      calls.push(`${init.method} ${u}`);
      return new Response(JSON.stringify({ key: 'BAAA' }), { status: 200 });
    });
    stubBrowser({ perm: 'granted' });
    expect(await enablePush()).toBe('on');
    expect(calls).toEqual(['GET /api/push/key', 'PUT /api/push']);
  });
  it('enable: push service unreachable (subscribe rejects) -> unavailable, no server write', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => {
      calls.push(`${init.method} ${u}`);
      return new Response(JSON.stringify({ key: 'BAAA' }));
    });
    stubBrowser({ perm: 'granted', subscribe: async () => Promise.reject(new DOMException('push service error', 'AbortError')) });
    expect(await enablePush()).toBe('unavailable');
    expect(calls).toEqual(['GET /api/push/key']);
  });
  it('enable: server rejects the subscription -> the browser subscription is rolled back', async () => {
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => (init.method === 'PUT' ? new Response('{}', { status: 400 }) : new Response(JSON.stringify({ key: 'BAAA' }))));
    const s = stubBrowser({ perm: 'granted' });
    await expect(enablePush()).rejects.toThrow();
    expect(s.fakeSub.unsubscribe).toHaveBeenCalled();
  });
  it('enable: a hanging push service times out into unavailable', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ key: 'BAAA' })));
    stubBrowser({ perm: 'granted', subscribe: () => new Promise(() => undefined) });
    const p = enablePush();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await p).toBe('unavailable');
  });
  it('disable: unsubscribes and deletes on the server, tolerating server errors', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => {
      calls.push(`${init.method} ${u}`);
      return new Response('', { status: 500 });
    });
    const unsub = vi.fn(async () => true);
    stubBrowser({ perm: 'granted', sub: { unsubscribe: unsub } });
    expect(await disablePush()).toBe('off');
    expect(unsub).toHaveBeenCalled();
    expect(calls).toEqual(['DELETE /api/push']);
  });
  it('decodes the VAPID key', () => {
    expect(Array.from(b64urlToBytes('AQID'))).toEqual([1, 2, 3]);
    expect(Array.from(b64urlToBytes('-_8'))).toEqual([251, 255]);
  });
});

import { handleNotificationClick } from './click';

describe('notification click message', () => {
  const mk = (open: boolean) => ({ overlayOpen: () => open, navigate: vi.fn() });
  it('a message tap lands on the chat list', () => {
    const d = mk(false);
    expect(handleNotificationClick({ type: 'notification-click', t: 'm' }, d)).toBe(true);
    expect(d.navigate).toHaveBeenCalledWith('/');
    const d2 = mk(true); // even with a layer open
    handleNotificationClick({ type: 'notification-click', t: 'm' }, d2);
    expect(d2.navigate).toHaveBeenCalledWith('/');
  });
  it('a call tap keeps an active incoming-call screen, else lands on the chat list', () => {
    const ringing = mk(true);
    handleNotificationClick({ type: 'notification-click', t: 'c' }, ringing);
    expect(ringing.navigate).not.toHaveBeenCalled();
    const none = mk(false);
    handleNotificationClick({ type: 'notification-click', t: 'c' }, none);
    expect(none.navigate).toHaveBeenCalledWith('/');
  });
  it('ignores unrelated messages', () => {
    const d = mk(false);
    for (const m of [null, 'x', { type: 'other' }, undefined]) expect(handleNotificationClick(m, d)).toBe(false);
    expect(d.navigate).not.toHaveBeenCalled();
  });
});
