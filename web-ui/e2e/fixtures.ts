import { type Browser, type BrowserContext, type Page, test as base, expect } from '@playwright/test';
import { type Stack, startStack } from './stack';
import { installSyntheticMedia } from './syntheticMedia';

export { expect };

export interface User {
  ctx: BrowserContext;
  page: Page;
  name: string;
  net: Awaited<ReturnType<typeof netSwitch>>;
}

/** CSP / Trusted Types violations seen by any page of the running test (the real Go server headers apply). */
const violations: string[] = [];

/**
 * Contexts made with browser.newContext() are NOT closed by the test runner. Left open, every finished test keeps 2+ live pages
 * (engine timers, reconnect loops, service worker) in the shared worker browser; WebKit then burns CPU in its UI process and
 * each later test gets slower (4 s -> 40 s after three tests) until the 90 s timeout: the "WebKit under load" failures.
 */
const openContexts = new Set<BrowserContext>();
export async function closeContexts(): Promise<void> {
  const all = [...openContexts];
  openContexts.clear();
  await Promise.all(all.map((c) => c.close().catch(() => undefined)));
}
const VIOLATION = /CSPVIOLATION|Content Security Policy|Trusted ?Type|Refused to (execute|load|apply|connect)/i;

export const test = base.extend<{ stack: Stack; _guard: void }>({
  _guard: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      violations.length = 0;
      try {
        await use();
        expect(violations, 'CSP / Trusted Types violations').toEqual([]);
      } finally {
        await closeContexts();
      }
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern
  stack: async ({}, use) => {
    const s = await startStack();
    await use(s);
    await closeContexts(); // pages first, then the server they talk to
    await s.stop();
  },
});

/** Console / CSP / page-error watchers for a page (also use it for extra pages opened in a user's context). */
export function watchPage(page: Page, name: string): void {
  if (process.env.E2E_LOG) page.on('console', (m) => console.log(`[${name}] ${m.text()}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && VIOLATION.test(m.text())) violations.push(`[${name}] ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    // WebKit reports a fetch that netSwitch/setOffline aborted on purpose as a page error even when the app handles it (the engine retries).
    if (/due to access control checks/.test(e.message)) return; // the text varies by WebKit build ("Fetch API cannot load <url> due to ..." or just the tail)
    throw new Error(`[${name}] page error: ${e.message}\n${e.stack ?? ""}`);
  });
}

/**
 * First-run screens (language choice, "turn on notifications") are skipped for ordinary tests by starting the context with those
 * localStorage keys already set (a one-shot storageState, NOT an init script: tests that erase the device must see it really empty).
 * The dedicated first-run specs pass `firstRun: true`.
 */
export const seededStorage = (url: string) => ({
  cookies: [],
  origins: [{ origin: new URL(url).origin, localStorage: [{ name: 'lang', value: 'en' }, { name: 'notif-asked', value: '1' }, { name: 'install-asked', value: '1' }, { name: 'lock-asked', value: '1' }] }],
});

export async function newUser(browser: Browser, stack: Stack, name: string, opts: Parameters<Browser['newContext']>[0] = {}, firstRun = false): Promise<User> {
  const ctx = await browser.newContext({ baseURL: stack.url, locale: 'en-US', ...(firstRun || opts.storageState ? {} : { storageState: seededStorage(stack.url) }), ...opts });
  openContexts.add(ctx);
  await ctx.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSPVIOLATION ${e.violatedDirective} ${e.blockedURI}`));
  });
  // WebKit/Firefox have no fake capture device: calls and voice use a synthetic stream there (Chromium has its own, see syntheticMedia.ts)
  if (browser.browserType().name() !== 'chromium' && process.env.E2E_SYNTH_MEDIA !== '0') await installSyntheticMedia(ctx);
  const net = await netSwitch(ctx);
  const page = await ctx.newPage();
  watchPage(page, name);
  return { ctx, page, name, net };
}

/** /setup#token -> name -> Start. The first user becomes the admin. */
export async function setupAdmin(u: User, stack: Stack): Promise<void> {
  await u.page.goto(`/setup#${stack.setupToken}`);
  await u.page.getByLabel('Your name').fill(u.name);
  await u.page.getByRole('button', { name: 'Start' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
}

/** New chat -> One person (or Group + name) -> returns the invite link. */
export async function createInvite(u: User, kind: 'direct' | 'group' = 'direct', groupName = 'Team'): Promise<string> {
  await u.page.getByRole('button', { name: 'New chat' }).first().click();
  if (kind === 'direct') await u.page.getByRole('button', { name: 'One person' }).click();
  else {
    await u.page.getByRole('button', { name: 'Group' }).click();
    await u.page.getByLabel('Group name').fill(groupName);
    await u.page.getByRole('button', { name: 'Create' }).click();
  }
  const el = u.page.locator('[data-link]');
  await expect(el).toBeVisible();
  const link = await el.getAttribute('data-link');
  return link!;
}

/** Opens an invite link in a fresh context as a new user and joins. */
export async function joinViaLink(u: User, link: string): Promise<void> {
  const url = new URL(link);
  await u.page.goto(`${url.pathname}${url.hash}`);
  await u.page.getByLabel('Your name').fill(u.name);
  await u.page.getByRole('button', { name: 'Start' }).click();
}

export async function send(u: User, text: string): Promise<void> {
  const box = u.page.getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  const fine = await u.page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
  if (fine) await box.press('Enter');
  else await u.page.getByRole('button', { name: 'Send' }).click();
}

/** Chat-list hamburger -> side menu -> Settings (the header settings icon is gone). Works in en/ru/uk. */
export async function openSettingsFromMenu(p: Page): Promise<void> {
  await p.getByRole('button', { name: /^(Open menu|Открыть меню|Відкрити меню)$/ }).click();
  await p.getByRole('dialog', { name: /^(Menu|Меню)$/ }).getByRole('button', { name: /^(Settings|Настройки|Налаштування)$/ }).click();
}

export const bubbles = (u: User) => u.page.locator('.msg .text');

/** Establishes A (admin) <-> B direct chat through the real invite flow; both end up with the chat open. */
export async function pair(browser: Browser, stack: Stack, aName = 'Alice', bName = 'Bob', opts: Parameters<Browser['newContext']>[0] = {}): Promise<{ a: User; b: User }> {
  const a = await newUser(browser, stack, aName, opts);
  const b = await newUser(browser, stack, bName, opts);
  await setupAdmin(a, stack);
  const link = await createInvite(a);
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  return { a, b };
}

/** Network switch for a context that keeps the page loadable: blocks /api and WebSockets (and drops open sockets). */
export async function netSwitch(ctx: BrowserContext) {
  let blocked = false;
  const open = new Set<{ close(): void }>();
  await ctx.route(/\/api\//, (r) => (blocked ? r.abort('internetdisconnected') : r.continue()));
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    if (blocked) {
      void ws.close();
      return;
    }
    const server = ws.connectToServer();
    open.add(ws);
    ws.onClose(() => open.delete(ws));
    void server;
  });
  return {
    off() {
      blocked = true;
      for (const w of [...open]) void w.close();
    },
    on() {
      blocked = false;
    },
  };
}

export async function texts(u: User): Promise<string[]> {
  return u.page.locator('.msg .text').allInnerTexts();
}

/** Condition wait: every running CSS animation/transition has finished. */
export const settled = (page: Page): Promise<void> =>
  page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))).then(() => undefined), new Promise<void>((r) => setTimeout(r, 2000))]));

/** Two animation frames (lets rAF-throttled work run). */
export const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Screenshot that ignores the CSP violation Playwright's own injected stylesheet causes (WebKit); app violations are still caught everywhere else. */
export async function shot(page: Page, path: string): Promise<void> {
  const n = violations.length;
  await page.screenshot({ path, caret: 'initial' });
  await page.evaluate(() => undefined); // let queued console events arrive
  violations.length = n;
}
