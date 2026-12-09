/** S8 e2e: service worker, offline shell, installability, push display/click (simulated), notification toggle, update flow. Real Go server. */
import { chromium, type Page } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { request as httpRequest, createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { bubbles, expect, newUser, pair, send, setupAdmin, test as base, type User } from './fixtures';
import { startStack, type Stack } from './stack';

const test = base.extend<{ pushStack: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  pushStack: async ({}, use) => {
    const s = await startStack({ env: { PUSH_TEST_ALLOW_PRIVATE_TARGETS: '1' } });
    await use(s);
    await s.stop();
  },
});

const controlled = (page: Page) => page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 20_000 });

async function cacheUrls(page: Page): Promise<{ name: string; urls: string[] }[]> {
  return page.evaluate(async () => {
    const out: { name: string; urls: string[] }[] = [];
    for (const name of await caches.keys()) out.push({ name, urls: (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname) });
    return out;
  });
}

test('1. SW registers on the real server, controls the page, caches only the shell (never /api or /ws), headers are right', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  await controlled(a.page);
  const reg = await a.page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    return { scope: r?.scope, active: !!r?.active };
  });
  expect(reg).toEqual({ scope: stack.url + '/', active: true });
  const all = await cacheUrls(a.page);
  const flat = all.flatMap((c) => c.urls);
  expect(flat).toContain('/index.html');
  expect(flat.some((u) => u.startsWith('/assets/') && u.endsWith('.js'))).toBe(true);
  expect(flat.some((u) => u.startsWith('/assets/') && u.endsWith('.css'))).toBe(true);
  expect(flat.filter((u) => /^\/(api|ws)(\/|$)/.test(u))).toEqual([]);
  expect(all.map((c) => c.name).sort()).toEqual(expect.arrayContaining([expect.stringMatching(/^shell-/)]));

  // after real traffic (chat creation hits /api and /ws) the caches still hold no API data
  await a.page.reload();
  await expect(a.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  expect((await cacheUrls(a.page)).flatMap((c) => c.urls).filter((u) => /^\/(api|ws)(\/|$)/.test(u))).toEqual([]);

  const sw = await a.page.request.get('/sw.js');
  expect(sw.headers()['cache-control']).toBe('no-cache');
  expect(sw.headers()['content-type']).toMatch(/javascript/);
  expect(sw.headers()['content-security-policy']).toContain("worker-src 'self'");
  const mf = await a.page.request.get('/manifest.webmanifest');
  expect(mf.headers()['content-type']).toContain('application/manifest+json');
  expect(mf.headers()['content-security-policy']).toContain("require-trusted-types-for 'script'");
  const manifest = (await mf.json()) as { icons: { src: string }[]; display: string };
  expect(manifest.display).toBe('standalone');
  for (const i of manifest.icons) expect((await a.page.request.get(i.src)).status(), i.src).toBe(200);
  expect(await a.page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/manifest.webmanifest');
  expect((await a.page.request.get('/icons/apple-touch-icon.png')).headers()['content-type']).toBe('image/png');
});

test('2. offline reload shows chats and cached messages; a send made offline is queued and goes out on reconnect', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'before');
  await expect(bubbles(b)).toHaveText(['before']);
  await controlled(a.page);
  await a.ctx.setOffline(true);
  await a.page.reload();
  // the app shell comes from the service worker, data from the local store
  await expect(a.page.locator('.row').first()).toBeVisible();
  await a.page.locator('.row').first().click();
  await expect(bubbles(a)).toHaveText(['before']);
  await send(a, 'queued offline');
  await expect(bubbles(a)).toHaveText(['before', 'queued offline']);
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', /pending|queued|sending/);
  await a.page.reload(); // still offline: the queued message survives a second reload
  await a.page.locator('.row').first().click();
  await expect(bubbles(a)).toHaveText(['before', 'queued offline']);
  await a.ctx.setOffline(false);
  await a.page.evaluate(() => dispatchEvent(new Event('online'))); // WebKit does not always fire it for setOffline(false); skip the reconnect back-off
  await expect(bubbles(b)).toHaveText(['before', 'queued offline'], { timeout: 60_000 });
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', /sent|delivered|read/, { timeout: 30_000 });
});

async function swWorker(user: User) {
  const sw = user.ctx.serviceWorkers()[0] ?? (await user.ctx.waitForEvent('serviceworker'));
  return sw;
}

test('3. a push event shows ONE generic localised notification with a collapsing tag; click focuses the app (chromium)', async ({ stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'ServiceWorker.deliverPushMessage is a CDP method');
  // the default headless shell reports notifications as denied; the new headless mode honours the grant
  const browser = await chromium.launch({ channel: 'chromium' });
  test.info().annotations.push({ type: 'browser', description: 'chromium channel (new headless)' });
  const u = await newUser(browser, stack, 'Alice');
  await u.ctx.grantPermissions(['notifications'], { origin: stack.url });
  await setupAdmin(u, stack);
  await controlled(u.page);
  const keeper = await u.ctx.newPage(); // keeps the browser and the CDP session alive when the app window is closed later
  const cdp = await u.ctx.newCDPSession(keeper);
  const regs: string[] = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: { registrationId: string }[] }) => e.registrations.forEach((r) => regs.push(r.registrationId)));
  // A push sent before the worker version is ACTIVATED is dropped silently (CI trace: registration event, push, then no notification for 10 s).
  const activated = new Set<string>();
  cdp.on('ServiceWorker.workerVersionUpdated', (e: { versions: { registrationId: string; status: string }[] }) =>
    e.versions.forEach((v) => v.status === 'activated' && activated.add(v.registrationId)),
  );
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => regs.length).toBeGreaterThan(0);
  await expect.poll(() => activated.has(regs[0]!)).toBe(true);
  const deliver = (data: unknown) => cdp.send('ServiceWorker.deliverPushMessage', { origin: stack.url, registrationId: regs[0]!, data: JSON.stringify(data) });
  // CDP gives no acknowledgement for a pushed message and Chromium drops it now and then on a loaded runner (a real push service is at-least-once too).
  // The tag collapses repeats, so: deliver again only while the expected state is not there yet.
  const deliverUntil = (data: unknown, ready: () => Promise<boolean>) =>
    expect
      .poll(async () => {
        const ok = await ready();
        if (!ok) await deliver(data);
        return ok;
      }, { timeout: 30_000, intervals: [250, 500, 1000, 2000] })
      .toBe(true);
  const shown = () =>
    u.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, tag: n.tag, body: n.body, data: n.data as unknown, renotify: (n as { renotify?: boolean }).renotify })));

  await deliverUntil({ t: 'm' }, async () => (await shown()).length > 0);
  expect(await shown()).toEqual([{ title: 'New message', tag: 'chat-m', body: '', data: { t: 'm' }, renotify: false }]);
  await deliver({ t: 'm' }); // repeat collapses into the same notification
  await deliver({ t: 'm', text: 'ignored' });
  await expect.poll(async () => (await shown()).length).toBe(1);
  await deliverUntil({ t: 'c' }, async () => (await shown()).length === 2);
  expect((await shown()).map((n) => n.title).sort()).toEqual(['Incoming call', 'New message']);
  await deliver('garbage'); // broken payload still yields the generic message
  await expect.poll(async () => (await shown()).length).toBe(2);

  // localisation follows the app language (stored for the worker)
  await u.page.goto('/settings');
  await u.page.getByRole('radio', { name: 'Русский' }).click();
  await expect(u.page.getByRole('heading', { name: 'Уведомления' })).toBeVisible();
  await u.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).forEach((n) => n.close()));
  await expect.poll(async () => (await shown()).length).toBe(0);
  await deliverUntil({ t: 'c' }, async () => (await shown()).length === 1);
  expect((await shown()).map((n) => n.title)).toEqual(['Входящий звонок']);

  // click: an open window is focused and told about it
  await u.page.evaluate(() => {
    (window as unknown as { __clicks: unknown[] }).__clicks = [];
    navigator.serviceWorker.addEventListener('message', (e) => (window as unknown as { __clicks: unknown[] }).__clicks.push(e.data));
  });
  const worker = await swWorker(u);
  await worker.evaluate(async () => {
    const reg = (self as unknown as { registration: { getNotifications(): Promise<unknown[]> } }).registration;
    const [n] = await reg.getNotifications();
    const ev = new (self as unknown as { NotificationEvent: new (t: string, i: unknown) => Event }).NotificationEvent('notificationclick', { notification: n });
    self.dispatchEvent(ev);
  });
  await expect.poll(() => u.page.evaluate(() => (window as unknown as { __clicks: unknown[] }).__clicks)).toEqual([{ type: 'notification-click', t: 'c' }]);
  // the page routes the tap: from Settings back to the chat list
  await expect.poll(() => new URL(u.page.url()).pathname).toBe('/');
  await expect(u.page.getByRole('button', { name: /Новый чат|New chat/ }).first()).toBeVisible();
  await expect.poll(async () => (await shown()).length).toBe(0); // clicked notification is closed

  // click with no window open: the app opens at /
  await u.page.close();
  await deliverUntil({ t: 'm' }, async () => (await worker.evaluate(async () => (await (self as unknown as { registration: { getNotifications(): Promise<unknown[]> } }).registration.getNotifications()).length)) === 1);
  // headless Chromium cannot open a real window from a worker: record the call instead
  const openedUrl = await worker.evaluate(async () => {
    const calls: string[] = [];
    const clients = (self as unknown as { clients: { openWindow: (u: string) => Promise<unknown> } }).clients;
    clients.openWindow = async (u: string) => void calls.push(u);
    const reg = (self as unknown as { registration: { getNotifications(): Promise<unknown[]> } }).registration;
    const [n] = await reg.getNotifications();
    const ev = new (self as unknown as { NotificationEvent: new (t: string, i: unknown) => Event & { waitUntil?: never } }).NotificationEvent('notificationclick', { notification: n });
    self.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 500));
    return calls;
  });
  expect(openedUrl).toEqual(['/']);
  await browser.close();
});

/** Mocks the browser push stack: the permission result and subscribe() behaviour are controlled by window.__perm / __subFail. */
async function mockPush(u: User, endpoint: string, perm: 'granted' | 'denied' | 'default', fail = false): Promise<void> {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p256dh = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(p256dh.x!, 'base64url'), Buffer.from(p256dh.y!, 'base64url')]).toString('base64url');
  await u.ctx.addInitScript(
    ({ endpoint, perm, fail, raw }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__perm = perm;
      w.__unsub = 0;
      w.PushManager ??= class {};
      w.Notification ??= class {};
      const N = w.Notification as unknown as { permission: string; requestPermission: () => Promise<string> };
      Object.defineProperty(N, 'permission', { get: () => w.__perm, configurable: true });
      N.requestPermission = async () => {
        w.__asked = ((w.__asked as number) ?? 0) + 1;
        return w.__perm as string;
      };
      let sub: unknown = null;
      const PM = (w.PushManager as { prototype: Record<string, unknown> }).prototype;
      PM.subscribe = async () => {
        if (fail) throw new DOMException('Registration failed - push service error', 'AbortError');
        sub = {
          endpoint,
          toJSON: () => ({ endpoint, keys: { p256dh: raw, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } }),
          unsubscribe: async () => {
            sub = null;
            (w.__unsub as number)++;
            return true;
          },
        };
        return sub;
      };
      PM.getSubscription = async () => sub;
    },
    { endpoint, perm, fail, raw },
  );
}

const toggle = (page: Page) => page.getByRole('switch', { name: 'Notifications' });

test('4. toggle: granted subscribes and registers on the server; off unsubscribes and deletes', async ({ browser, pushStack, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit desktop does not expose the Push API surface the mock replaces');
  const u = await newUser(browser, pushStack, 'Alice');
  await mockPush(u, 'http://127.0.0.1:9/push/abc', 'default');
  await setupAdmin(u, pushStack);
  await controlled(u.page);
  await u.page.goto('/settings');
  await expect(toggle(u.page)).toHaveAttribute('aria-checked', 'false');
  expect(await u.page.evaluate(() => (window as unknown as { __asked?: number }).__asked ?? 0)).toBe(0); // never asked before the tap
  await u.page.evaluate(() => ((window as unknown as { __perm: string }).__perm = 'granted'));
  await toggle(u.page).click();
  await expect(toggle(u.page)).toHaveAttribute('aria-checked', 'true');
  expect(pushStack.sql('select count(*) from push_subscriptions')).toBe('1');
  expect(pushStack.sql('select endpoint from push_subscriptions')).toBe('http://127.0.0.1:9/push/abc');
  await toggle(u.page).click();
  await expect(toggle(u.page)).toHaveAttribute('aria-checked', 'false');
  expect(pushStack.sql('select count(*) from push_subscriptions')).toBe('0');
  expect(await u.page.evaluate(() => (window as unknown as { __unsub: number }).__unsub)).toBe(1);
});

test('5. toggle: denied -> blocked line, nothing subscribed', async ({ browser, pushStack, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit desktop does not expose the Push API surface the mock replaces');
  const denied = await newUser(browser, pushStack, 'Denied');
  await mockPush(denied, 'http://127.0.0.1:9/x', 'default');
  await setupAdmin(denied, pushStack);
  await denied.page.goto('/settings');
  await expect(toggle(denied.page)).toHaveAttribute('aria-checked', 'false');
  await denied.page.evaluate(() => ((window as unknown as { __perm: string }).__perm = 'denied'));
  await toggle(denied.page).click();
  await expect(denied.page.getByText('Blocked in browser settings')).toBeVisible();
  await expect(toggle(denied.page)).toBeDisabled();
  expect(pushStack.sql('select count(*) from push_subscriptions')).toBe('0');
});

test('6. push service unreachable (subscribe fails): calm "not available", app keeps working', async ({ browser, stack, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit desktop does not expose the Push API surface the mock replaces');
  const u = await newUser(browser, stack, 'Alice');
  await mockPush(u, 'http://127.0.0.1:9/z', 'granted', true);
  await setupAdmin(u, stack);
  await controlled(u.page);
  await u.page.goto('/settings');
  await toggle(u.page).click();
  await expect(u.page.getByText('Not available on this device')).toBeVisible();
  await expect(toggle(u.page)).toBeDisabled();
  expect(stack.sql('select count(*) from push_subscriptions')).toBe('0');
  await u.page.goto('/');
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
});

test('7. title counter and badge while the app is hidden; cleared when visible', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'hi');
  await expect(bubbles(b)).toHaveText(['hi']);
  await a.page.goto('/'); // chat list, nothing open
  await expect(a.page.locator('.row').first()).toBeVisible();
  await a.page.evaluate(() => {
    const w = window as unknown as { __badge: unknown[] };
    w.__badge = [];
    const nav = navigator as unknown as Record<string, unknown>;
    nav.setAppBadge = async (n?: number) => void w.__badge.push(n);
    nav.clearAppBadge = async () => void w.__badge.push('clear');
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await send(b, 'ping');
  await expect.poll(() => a.page.title()).toBe('(1) Chat');
  expect(await a.page.evaluate(() => (window as unknown as { __badge: unknown[] }).__badge)).toContain(1);
  await a.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => a.page.title()).toBe('Chat');
  expect(await a.page.evaluate(() => (window as unknown as { __badge: unknown[] }).__badge.at(-1))).toBe('clear');
});

/** Reverse proxy to the real server that can serve a different sw.js ("a new deployment"); HTTP and WebSocket pass through. */
async function proxy(target: string, patchSw: (orig: string) => string): Promise<{ url: string; server: Server }> {
  const t = new URL(target);
  const server = createServer((req, res) => {
    const up = httpRequest({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      if (req.url === '/sw.js') {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => {
          const body = patchSw(Buffer.concat(chunks).toString('utf8'));
          const h = { ...r.headers };
          delete h['content-length'];
          delete h['content-encoding'];
          res.writeHead(r.statusCode ?? 200, h);
          res.end(body);
        });
        return;
      }
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  server.on('upgrade', (req, socket, head) => {
    const up = connect(Number(t.port), t.hostname, () => {
      const lines = Object.entries(req.headers).map(([k, v]) => `${k}: ${String(v)}`);
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/** The built worker as a "new deployment": another build id (so another cache name) and other bytes; `broken` adds a precache file the server does not have. */
function deployed(orig: string, version: string, broken = false): string {
  if (version === 'v1') return orig;
  let out = orig.replace(/`([0-9a-f]{12})`/, (_m, id: string) => '`' + id + version + '`') + '\n//' + version;
  if (out === orig + '\n//' + version) throw new Error('deployed(): the build id pattern no longer matches the built sw.js');
  if (broken) {
    const before = out;
    out = out.split('`/,/assets/').join('`/api/__no_such_file__,/,/assets/');
    if (out === before) throw new Error('deployed(): the precache list pattern no longer matches the built sw.js');
  }
  return out;
}

test('8. update flow: a new version switches on by itself, "Update" reloads into it, only the previous build is kept', async ({ browser, stack, browserName }) => {
  test.skip(browserName === 'webkit', 'covered on chromium; WebKit service-worker update timing is not deterministic in the harness');
  let version = 'v1';
  const p = await proxy(stack.url, (orig) => deployed(orig, version));
  try {
    const u = await newUser(browser, { ...stack, url: p.url } as Stack, 'Alice');
    await u.page.goto(`/setup#${stack.setupToken}`);
    await u.page.getByLabel('Your name').fill('Alice');
    await u.page.getByRole('button', { name: 'Start' }).click();
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    await controlled(u.page);
    const shells = async () => (await cacheUrls(u.page)).map((c) => c.name).filter((n) => n.startsWith('shell-'));
    expect(await shells()).toHaveLength(1);
    version = 'v2'; // "deploy"
    await u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    // no tap needed: the worker activates itself, the page (visible, just used) waits for a quiet moment and offers the button
    await expect(u.page.getByRole('button', { name: 'Update and reload' })).toBeVisible({ timeout: 20_000 });
    await expect(u.page.getByText('New version ready')).toBeVisible();
    await expect.poll(async () => u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !r?.waiting && !!r?.active))).toBe(true);
    expect(await shells()).toHaveLength(2); // the previous build stays for pages that have not reloaded yet
    const nav = u.page.waitForNavigation({ timeout: 20_000 });
    await u.page.getByRole('button', { name: 'Update and reload' }).click();
    await nav;
    await controlled(u.page);
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    await expect(u.page.getByText('New version ready')).toHaveCount(0);
    // the next deploy keeps only the one before it: v1 is gone, v2 (what this page ran) and v3 remain
    version = 'v3';
    await u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    // the page has just been reloaded and not touched: this one is applied by itself (no card), see test 10
    await expect
      .poll(async () => (await shells().catch(() => [])).sort()) // the page may reload under the poll: try again
      .toEqual([expect.stringMatching(/v2$/), expect.stringMatching(/v3$/)]);
  } finally {
    p.server.closeAllConnections();
    p.server.close();
  }
});

test('10. a new version found right after opening the app is applied by itself, with no button and no card', async ({ browser, stack, browserName }) => {
  test.skip(browserName === 'webkit', 'covered on chromium; WebKit service-worker update timing is not deterministic in the harness');
  let version = 'v1';
  const p = await proxy(stack.url, (orig) => deployed(orig, version));
  try {
    const u = await newUser(browser, { ...stack, url: p.url } as Stack, 'Alice');
    await u.page.goto(`/setup#${stack.setupToken}`);
    await u.page.getByLabel('Your name').fill('Alice');
    await u.page.getByRole('button', { name: 'Start' }).click();
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    await controlled(u.page);
    version = 'v2'; // "deploy", then the user opens the app again
    await u.page.reload();
    const t0 = Date.now();
    // A page.evaluate that races the automatic reload throws "Execution context was destroyed": that IS the reload happening, so it counts as "old page gone".
    const reloaded = (e: unknown) => /Execution context was destroyed|navigat/i.test(String(e));
    await u.page.evaluate(() => ((window as unknown as { __old?: boolean }).__old = true)).catch((e) => { if (!reloaded(e)) throw e; }); // gone after the automatic reload
    await expect
      .poll(() => u.page.evaluate(() => (window as unknown as { __old?: boolean }).__old ?? false).catch((e) => { if (reloaded(e)) return false; throw e; }), { timeout: 15_000 })
      .toBe(false);
    console.log(`update applied ${Date.now() - t0} ms after the app opened`);
    await controlled(u.page);
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    await expect(u.page.getByRole('button', { name: 'Update and reload' })).toHaveCount(0);
    await expect(u.page.getByText('New version ready')).toHaveCount(0);
  } finally {
    p.server.closeAllConnections();
    p.server.close();
  }
});

test('9. a broken deploy changes nothing and the next good one still arrives', async ({ browser, stack, browserName }) => {
  test.skip(browserName === 'webkit', 'covered on chromium; WebKit service-worker update timing is not deterministic in the harness');
  let version = 'v1';
  const p = await proxy(stack.url, (orig) => deployed(orig, version, version === 'broken'));
  try {
    const u = await newUser(browser, { ...stack, url: p.url } as Stack, 'Alice');
    await u.page.goto(`/setup#${stack.setupToken}`);
    await u.page.getByLabel('Your name').fill('Alice');
    await u.page.getByRole('button', { name: 'Start' }).click();
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    await controlled(u.page);
    version = 'broken';
    const failed = await u.page.evaluate(async () => {
      const reg = (await navigator.serviceWorker.getRegistration())!;
      const done = new Promise<string>((resolve) => {
        reg.addEventListener('updatefound', () => {
          const w = reg.installing!;
          w.addEventListener('statechange', () => {
            if (w.state === 'redundant' || w.state === 'installed' || w.state === 'activated') resolve(w.state);
          });
        });
      });
      await reg.update();
      return Promise.race([done, new Promise<string>((r) => setTimeout(() => r('timeout'), 15_000))]);
    });
    expect(failed).toBe('redundant'); // the install was abandoned
    await expect(u.page.getByText('New version ready')).toHaveCount(0);
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible(); // still the working version
    version = 'fixed'; // the operator redeploys
    await u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await expect(u.page.getByRole('button', { name: 'Update and reload' })).toBeVisible({ timeout: 20_000 });
    const nav = u.page.waitForNavigation({ timeout: 20_000 });
    await u.page.getByRole('button', { name: 'Update and reload' }).click();
    await nav;
    await controlled(u.page);
    await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  } finally {
    p.server.closeAllConnections();
    p.server.close();
  }
});
