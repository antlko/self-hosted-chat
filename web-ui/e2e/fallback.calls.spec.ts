/**
 * Calls e2e: direct-connection fallback (ADR-008). TURN is configured but UNREACHABLE (dead ports), so the relay never connects.
 * Chromium, fake media, loopback. STUN: the stack's Go server derives `stun:127.0.0.1:<port>` from the (dead) UDP turn: URL
 * (`stun` field of GET /api/turn); nothing answers there, so the call connects through HOST candidates (loopback), which is what
 * the fallback must produce after both sides agreed. No interception of /api/turn is needed (asserted below).
 */
import { expect, openSettingsFromMenu, pair, test as base, type User } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, connected, dialog, hookPcs, net, ring, status } from './calls.helpers';
import type { Page } from '@playwright/test';
import type { Stack } from './stack';

const test = base.extend<{ dead: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  dead: async ({}, use) => {
    const s = await startCallStack('dead');
    await use(s);
    await s.stop();
  },
});

/** Records the TYPE of every local candidate any PeerConnection of the page gathers (host / srflx / relay), and whether the hint ever showed. */
async function hookCands(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __cands?: string[]; __hint?: boolean };
    if (w.__cands) return;
    w.__cands = [];
    w.__hint = false;
    const Orig = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Orig {
      constructor(cfg?: RTCConfiguration) {
        super(cfg);
        this.addEventListener('icecandidate', (e) => {
          if (e.candidate) w.__cands!.push(e.candidate.type ?? 'unknown');
        });
      }
    };
    new MutationObserver(() => {
      if (document.body.innerText.includes('Trying a direct connection')) w.__hint = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}
const cands = (u: User): Promise<string[]> => u.page.evaluate(() => (window as unknown as { __cands: string[] }).__cands);
const nonRelay = async (u: User): Promise<string[]> => (await cands(u)).filter((t) => t !== 'relay');
const hintSeen = (u: User): Promise<boolean> => u.page.evaluate(() => (window as unknown as { __hint: boolean }).__hint);
const policies = (u: User): Promise<string[]> =>
  u.page.evaluate(() => ((window as unknown as { __pcs: RTCPeerConnection[] }).__pcs ?? []).map((p) => p.getConfiguration().iceTransportPolicy ?? 'all'));
const setFallback = (u: User, on: boolean): Promise<void> => u.page.evaluate((v) => (v ? localStorage.removeItem('calls.fallback') : localStorage.setItem('calls.fallback', '0')), on);

async function prepare(browser: Parameters<typeof pair>[0], stack: Stack, o: { a?: boolean; b?: boolean }): Promise<{ a: User; b: User }> {
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  // the server hands out a `stun` entry (Dev-Server field); the fallback uses it only after both agreed
  const r = await a.page.evaluate(async () => (await fetch('/api/turn')).json() as Promise<{ stun?: string[] }>);
  expect(r.stun?.length, 'GET /api/turn carries a stun entry').toBeGreaterThan(0);
  await setFallback(a, o.a ?? true);
  await setFallback(b, o.b ?? true);
  for (const u of [a, b]) {
    await hookPcs(u.page);
    await hookCands(u.page);
  }
  return { a, b };
}

/** Settings > Call diagnostics text of the page (client-side navigation: the in-memory log survives). */
async function diagText(u: User): Promise<string> {
  await openSettingsFromMenu(u.page);
  const row = u.page.getByRole('button', { name: 'Call diagnostics' });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  const panel = u.page.locator('.diag');
  await expect(panel).toBeVisible();
  return panel.innerText();
}

const ended = /Connection lost|Call ended/;

test('both settings ON (default), relay dead: after the 12 s trigger the call connects directly, selected pair is not relay, the hint shows, and nothing direct was gathered before', async ({ browser, dead, browserName }) => {
  test.skip(browserName !== 'chromium', 'loopback host candidates and fake devices: Chromium only');
  test.setTimeout(150_000);
  const { a, b } = await prepare(browser, dead, {});
  await ring(a, b);
  const t = Date.now();
  await answerButton(b).click();
  // before the trigger: relay only, no host/srflx candidate on either side (measuring pause, not a wait for state)
  await a.page.waitForTimeout(8000);
  expect(await nonRelay(a)).toEqual([]);
  expect(await nonRelay(b)).toEqual([]);
  expect(await policies(a)).toEqual(['relay']);
  expect(await policies(b)).toEqual(['relay']);
  const ms = await connected(a, b, t, 30_000);
  expect(ms, 'connects after the 12 s trigger, not before').toBeGreaterThan(11_000);
  console.log(`FALLBACK both ON: connected ${ms} ms after Accept`);
  for (const u of [a, b]) {
    expect((await nonRelay(u)).length, 'host/srflx candidates exist only now').toBeGreaterThan(0);
    expect((await policies(u)).at(-1)).toBe('all');
    await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    const n = await net(u.page);
    expect(n.selectedLocalType).not.toBe('relay');
    expect(['host', 'srflx', 'prflx']).toContain(n.selectedLocalType);
    expect(await hintSeen(u), 'the calm "Trying a direct connection…" hint showed').toBe(true);
  }
  await dialog(a).getByRole('button', { name: 'End call' }).click();
  await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
  await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  const text = await diagText(a);
  expect(text).toMatch(/Direct fallback\s*\n?\s*connected/i);
  expect(text).toMatch(/\bdirect x[12]\b/);
  expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/); // the log never has the loopback addresses
});

test('callee setting OFF: the caller asks, the callee says no, the call stays relay-only and ends after the normal timeout; the callee never gathers a host/srflx candidate', async ({ browser, dead, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium only');
  test.setTimeout(150_000);
  const { a, b } = await prepare(browser, dead, { b: false });
  await ring(a, b);
  await answerButton(b).click();
  await expect(status(a)).toHaveText(ended, { timeout: 75_000 });
  await expect(dialog(a)).toHaveCount(0, { timeout: 15_000 });
  await expect(dialog(b)).toHaveCount(0, { timeout: 30_000 });
  for (const u of [a, b]) {
    expect(await nonRelay(u), 'no host/srflx candidate was ever created').toEqual([]);
    expect(new Set(await policies(u))).toEqual(new Set(['relay']));
    expect(await hintSeen(u)).toBe(false);
  }
  const ta = await diagText(a);
  expect(ta).toMatch(/Direct fallback\s*\n?\s*refused/i);
  expect(ta).toMatch(/\bdirect x1\b/);
  expect(ta).toMatch(/\bdirectno x1\b/);
});

test('caller setting OFF: nothing about direct is sent, nobody gathers a host/srflx candidate', async ({ browser, dead, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium only');
  test.setTimeout(150_000);
  const { a, b } = await prepare(browser, dead, { a: false });
  await ring(a, b);
  await answerButton(b).click();
  await expect(status(a)).toHaveText(ended, { timeout: 75_000 });
  await expect(dialog(a)).toHaveCount(0, { timeout: 15_000 });
  await expect(dialog(b)).toHaveCount(0, { timeout: 30_000 });
  for (const u of [a, b]) {
    expect(await nonRelay(u)).toEqual([]);
    expect(new Set(await policies(u))).toEqual(new Set(['relay']));
  }
  const noDirect = /Direct fallback|\bdirect x|\bdirectno|\bdirectok/;
  expect(await diagText(a)).not.toMatch(noDirect);
  expect(await diagText(b)).not.toMatch(noDirect);
});
