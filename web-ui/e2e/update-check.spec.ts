/**
 * Menu "Check for updates" + the cache-busting version probe, on a real Go server behind a proxy that plays the part of a stale CDN edge:
 * /sw.js is served OLD (or as a new deployment) and /version.json says which build is "current". Chromium only (service-worker update timing).
 */
import { devices, type Page } from '@playwright/test';
import { request as httpRequest, createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { expect, newUser, shot, test as base } from './fixtures';
import { startStack, type Stack } from './stack';

const SHOTS = process.env.UPD_SHOTS ?? '';
const NEW_BUILD = 'ffffffffffffffff';

interface Edge {
  url: string;
  server: Server;
  /** true: the "deployment" happened (version.json names a new build). */
  deployed: boolean;
  /** true: /sw.js still serves the old bytes (stale edge); false after a deployment: the new worker. */
  staleSw: boolean;
  /** the next document navigation ends the stale period (the edge got purged, e.g. by the hard reset's fresh requests). */
  healOnNavigation: boolean;
  /** /version.json cannot be read (only the live connection says anything). */
  versionDown: boolean;
  swFetches: number;
  versionFetches: string[];
}

function swAsNewBuild(orig: string): string {
  const out = orig.replace(/`([0-9a-f]{12})`/, (_m, id: string) => '`' + id + 'v2`') + '\n//v2';
  if (out === orig + '\n//v2') throw new Error('the build id pattern no longer matches the built sw.js');
  return out;
}

async function edge(target: string): Promise<Edge> {
  const t = new URL(target);
  const e = { versionDown: false, deployed: false, staleSw: false, healOnNavigation: false, swFetches: 0, versionFetches: [] as string[] } as Edge;
  e.server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === '/version.json') {
      e.versionFetches.push(req.url ?? '');
      if (e.versionDown) {
        res.writeHead(503);
        res.end();
        return;
      }
      if (e.deployed) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ build: NEW_BUILD, version: 'v9.9.9' }));
        return;
      }
    }
    if (e.healOnNavigation && req.headers['sec-fetch-dest'] === 'document') {
      e.healOnNavigation = false;
      e.staleSw = false;
    }
    const up = httpRequest({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: path === '/sw.js' ? { ...req.headers, 'accept-encoding': 'identity' } : req.headers }, (r) => { // sw.js is rewritten below as text, so ask upstream for the plain file (a stale precompressed .br/.gz in dist would otherwise reach the browser undecoded)
      if (path === '/sw.js') {
        e.swFetches++;
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => {
          const orig = Buffer.concat(chunks).toString('utf8');
          const body = e.deployed && !e.staleSw ? swAsNewBuild(orig) : orig;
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
  e.server.on('upgrade', (req, socket, head) => {
    const up = connect(Number(t.port), t.hostname, () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${String(v)}`).join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  await new Promise<void>((r) => e.server.listen(0, '127.0.0.1', r));
  e.url = `http://127.0.0.1:${(e.server.address() as AddressInfo).port}`;
  return e;
}

const test = base.extend<{ cdn: Edge }>({
  cdn: async ({ stack }, use) => {
    const e = await edge(stack.url);
    await use(e);
    e.server.closeAllConnections();
    e.server.close();
  },
});

const controlled = (page: Page) => page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 20_000 });
const shells = (page: Page) =>
  page.evaluate(async () => (await caches.keys()).filter((n) => n.startsWith('shell-')).sort());

async function signedIn(browser: Parameters<typeof newUser>[0], stack: Stack, cdn: Edge, opts: Parameters<typeof newUser>[3] = {}, withWorker = true) {
  const u = await newUser(browser, { ...stack, url: cdn.url } as Stack, 'Alice', opts);
  await u.page.goto(`/setup#${stack.setupToken}`);
  await u.page.getByLabel('Your name').fill('Alice');
  await u.page.getByRole('button', { name: 'Start' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  if (withWorker) await controlled(u.page);
  return u;
}
const openMenu = async (page: Page) => {
  await page.getByRole('button', { name: 'Open menu' }).click();
  return page.getByRole('dialog', { name: 'Menu' });
};

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'service-worker update timing is deterministic on Chromium only');
});

test('menu shows the version and "Check for updates"; with nothing new it says so', async ({ browser, stack, cdn }) => {
  const u = await signedIn(browser, stack, cdn);
  const menu = await openMenu(u.page);
  await expect(menu.getByText(/^Version /)).toBeVisible();
  const item = menu.getByRole('button', { name: 'Check for updates' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(menu.getByRole('button', { name: 'You have the latest version' })).toBeVisible({ timeout: 15_000 });
  expect(cdn.versionFetches.length).toBeGreaterThan(0);
  expect(cdn.versionFetches.every((v) => /^\/version\.json\?n=[a-z0-9]+$/.test(v))).toBe(true); // always a fresh nonce
});

test('a new deployment: the check finds it, the same item applies it, no hard reset needed', async ({ browser, stack, cdn }) => {
  const u = await signedIn(browser, stack, cdn);
  const before = await shells(u.page);
  cdn.deployed = true; // version.json names a new build and /sw.js is the new worker
  const menu = await openMenu(u.page);
  await menu.getByRole('button', { name: 'Check for updates' }).click();
  const go = menu.getByRole('button', { name: /Update and reload/ });
  await expect(go).toBeVisible({ timeout: 20_000 });
  await expect(menu.getByText('Update found')).toBeVisible();
  const nav = u.page.waitForNavigation({ timeout: 20_000 });
  await go.click();
  await nav;
  await controlled(u.page);
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  const after = await shells(u.page);
  expect(after.some((n) => n.endsWith('v2'))).toBe(true);
  expect(after).not.toEqual(before);
});

test('stale edge (old sw.js, new version.json): the button still gets the app to the new worker, session intact', async ({ browser, stack, cdn }) => {
  test.setTimeout(120_000);
  const u = await signedIn(browser, stack, cdn);
  await u.page.evaluate(() => localStorage.setItem('probe-marker', 'kept'));
  cdn.deployed = true;
  cdn.staleSw = true; // the edge keeps handing out the OLD sw.js
  const menu = await openMenu(u.page);
  await menu.getByRole('button', { name: 'Check for updates' }).click();
  await expect(menu.getByRole('button', { name: 'Checking…' })).toBeVisible();
  const go = menu.getByRole('button', { name: /Update and reload/ });
  await expect(go).toBeVisible({ timeout: 30_000 }); // after ~10 s of the worker not moving
  expect((await shells(u.page)).some((n) => n.endsWith('v2'))).toBe(false); // really still the old worker
  cdn.healOnNavigation = true; // the reset's fresh requests reach a healthy edge
  const nav = u.page.waitForNavigation({ timeout: 20_000 });
  await go.click();
  await nav;
  await controlled(u.page);
  // signed in (the session, the local database and app-lock settings are untouched) and now on the new worker
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  expect(await u.page.evaluate(() => localStorage.getItem('probe-marker'))).toBe('kept');
  await expect.poll(async () => (await shells(u.page)).some((n) => n.endsWith('v2')), { timeout: 20_000 }).toBe(true);
});

test('stale edge found by itself at start: the card appears and its button does the reset', async ({ browser, stack, cdn }) => {
  test.setTimeout(120_000);
  const u = await signedIn(browser, stack, cdn);
  cdn.deployed = true;
  cdn.staleSw = true;
  await u.page.reload(); // the app starts, asks /version.json, the worker does not move
  await expect(u.page.getByRole('button', { name: 'Update now' })).toBeVisible({ timeout: 40_000 });
  cdn.healOnNavigation = true;
  const nav = u.page.waitForNavigation({ timeout: 20_000 });
  await u.page.getByRole('button', { name: 'Update now' }).click();
  await nav;
  await controlled(u.page);
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
});

test('offline: "Could not check (offline)"', async ({ browser, stack, cdn }) => {
  const u = await signedIn(browser, stack, cdn);
  const menu = await openMenu(u.page);
  await u.ctx.setOffline(true);
  await menu.getByRole('button', { name: 'Check for updates' }).click();
  await expect(menu.getByRole('button', { name: /Could not check \(offline\)/ })).toBeVisible({ timeout: 15_000 });
  await u.ctx.setOffline(false);
});

test('phone (touch, Pixel 7): the menu entry works with the layer open and the new version is reached', async ({ browser, stack, cdn }) => {
  const { defaultBrowserType: _d, ...pixel } = devices['Pixel 7'];
  void _d;
  const u = await signedIn(browser, stack, cdn, pixel);
  cdn.deployed = true;
  const menu = await openMenu(u.page);
  await menu.getByRole('button', { name: 'Check for updates' }).tap();
  const go = menu.getByRole('button', { name: /Update and reload/ });
  await expect(go).toBeVisible({ timeout: 20_000 });
  await go.tap();
  await controlled(u.page);
  await expect.poll(async () => (await shells(u.page)).some((n) => n.endsWith('v2')), { timeout: 20_000 }).toBe(true);
});

for (const scheme of ['light', 'dark'] as const) {
  for (const kind of ['desktop', 'phone'] as const) {
    test(`screenshot: menu, ${kind}, ${scheme}`, async ({ browser, stack, cdn }) => {
      test.skip(!SHOTS, 'set UPD_SHOTS=<dir> to write the screenshots');
      const { defaultBrowserType: _d, ...pixel } = devices['Pixel 7'];
      void _d;
      const u = await signedIn(browser, stack, cdn, { colorScheme: scheme, ...(kind === 'phone' ? pixel : { viewport: { width: 1100, height: 760 } }) });
      const menu = await openMenu(u.page);
      await expect(menu.getByText(/^Version /)).toBeVisible();
      await expect.poll(async () => (await u.page.locator('.drawer-panel').boundingBox())?.x).toBe(0); // the slide-in has finished
      await shot(u.page, `${SHOTS}/menu-${kind}-${scheme}-idle.png`);
      cdn.deployed = true;
      await menu.getByRole('button', { name: 'Check for updates' }).click();
      await expect(menu.getByRole('button', { name: /Update and reload/ })).toBeVisible({ timeout: 20_000 });
      await shot(u.page, `${SHOTS}/menu-${kind}-${scheme}-found.png`);
    });
  }
}

/** The live connection says the server has another build: rewrites the `welcome` frame on its way to the page. */
async function announce(page: Page, build: string) {
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => {
      try {
        const f = JSON.parse(String(m)) as { t?: string };
        if (f.t === 'welcome') return ws.send(JSON.stringify({ ...f, build }));
      } catch {
        /* not JSON: pass on */
      }
      ws.send(m);
    });
  });
}

test('no service worker at all: the welcome-announced build shows in the menu, a card appears and the tap reloads through a new URL', async ({ browser, stack, cdn }) => {
  test.setTimeout(120_000);
  const u = await signedIn(browser, stack, cdn, { serviceWorkers: 'block' }, false);
  expect(await u.page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  cdn.versionDown = true; // only the live connection can tell
  await announce(u.page, NEW_BUILD);
  await u.page.reload(); // reconnects: the welcome now names another build
  // nothing to wait for without a worker: the offer comes at once
  await expect(u.page.getByRole('button', { name: 'Update now' })).toBeVisible({ timeout: 30_000 });
  await u.page.getByRole('button', { name: 'Cancel' }).click();
  const menu = await openMenu(u.page); // the menu item says the same
  await expect(menu.getByRole('button', { name: 'Update and reload' })).toBeVisible(); // plain row: no build ids in the text (6924057)
  const busted = u.page.waitForRequest((r) => r.isNavigationRequest() && /[?&]v=ffffffffffffffff/.test(r.url()), { timeout: 20_000 });
  await menu.getByRole('button', { name: 'Update and reload' }).click();
  await busted;
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible(); // still signed in
  await expect.poll(() => u.page.url()).not.toMatch(/[?&]v=/); // the query is removed again
});

/** FORCE_UPDATE on (the default) and off, on a real server: the marker in /sw.js, the message to open windows, the page's safe reload. */
for (const flag of ['on', 'off'] as const) {
  test(`force update ${flag}: marker in sw.js, ${flag === 'on' ? 'the new worker tells the page and it reloads by itself' : 'no message, the normal controllerchange reload still works'}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const stack = await startStack({ env: { FORCE_UPDATE: flag } });
    const cdn = await edge(stack.url);
    try {
      const u = await signedIn(browser, stack, cdn);
      const sw = await u.page.evaluate(() => fetch('/sw.js', { cache: 'no-store' }).then((r) => r.text()));
      expect(sw.startsWith('self.__FORCE_UPDATE__=true;')).toBe(flag === 'on');
      await u.page.reload(); // a fresh, untouched page: the safe path may reload it at once
      await u.page.evaluate(() => {
        (window as unknown as { __old?: boolean }).__old = true;
        sessionStorage.removeItem('fu-msgs');
        // sessionStorage survives the reload the message may cause
        navigator.serviceWorker.addEventListener('message', (e) => sessionStorage.setItem('fu-msgs', (sessionStorage.getItem('fu-msgs') ?? '') + ',' + String((e.data as { type?: string })?.type)));
      });
      cdn.deployed = true; // a new build took over
      await u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
      // the page reaches the new version by itself in both cases (a fresh untouched page: nothing to lose)
      await expect.poll(() => u.page.evaluate(() => (window as unknown as { __old?: boolean }).__old ?? false).catch(() => false), { timeout: 20_000 }).toBe(false);
      await controlled(u.page);
      const msgs = await u.page.evaluate(() => sessionStorage.getItem('fu-msgs') ?? '');
      if (flag === 'on') expect(msgs).toContain('force-update');
      else expect(msgs).not.toContain('force-update');
      await controlled(u.page);
      await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
    } finally {
      cdn.server.closeAllConnections();
      cdn.server.close();
      await stack.stop();
    }
  });
}

test('a busy page (open dialog) is not reloaded by a force-update; the card comes once the dialog is closed', async ({ browser, stack, cdn }) => {
  test.setTimeout(240_000);
  const u = await signedIn(browser, stack, cdn);
  await u.page.goto('/settings');
  await u.page.getByRole('button', { name: 'Sign out of this device' }).click();
  const dialog = u.page.getByRole('dialog', { name: 'Sign out of this device' });
  await expect(dialog).toBeVisible();
  await u.page.evaluate(() => {
    (window as unknown as { __old?: boolean }).__old = true;
    sessionStorage.removeItem('fu-msgs');
    navigator.serviceWorker.addEventListener('message', (e) => sessionStorage.setItem('fu-msgs', (sessionStorage.getItem('fu-msgs') ?? '') + ',' + String((e.data as { type?: string })?.type)));
  });
  cdn.deployed = true;
  await u.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  await expect.poll(() => u.page.evaluate(() => sessionStorage.getItem('fu-msgs') ?? ''), { timeout: 20_000 }).toContain('force-update');
  // the idle time (45 s) passes with the dialog open: the page must stay (a bounded wait for a navigation that must NOT come)
  await expect(u.page.waitForNavigation({ timeout: 55_000 })).rejects.toThrow(/Timeout/);
  expect(await u.page.evaluate(() => (window as unknown as { __old?: boolean }).__old)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // nothing holds it any more: the calm moment offers the card, and its button goes to the new version
  await expect(u.page.getByRole('button', { name: 'Update now' })).toBeVisible({ timeout: 30_000 });
  const nav = u.page.waitForNavigation({ timeout: 20_000 });
  await u.page.getByRole('button', { name: 'Update now' }).click();
  await nav;
});
