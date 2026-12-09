/**
 * Calls e2e: Settings > Call diagnostics after a real call (ADR-006): content, Copy, privacy (no addresses, ports, candidate/SDP text,
 * call or user ids), layout (no horizontal overflow) and screenshots in 4 variants (desktop/phone x dark/light) into E2E_DIAG_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { expect, openSettingsFromMenu, pair, test as base } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, connected, dialog, hookPcs, ring } from './calls.helpers';
import type { Stack } from './stack';

const SHOTS = process.env.E2E_DIAG_SHOTS ?? '/private/tmp/claude-501/s/237888962966/scratchpad/shots-diag';

const test = base.extend<{ udp: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  udp: async ({}, use) => {
    const s = await startCallStack('udp');
    await use(s);
    await s.stop();
  },
});

const FORBIDDEN: [string, RegExp][] = [
  ['IPv4', /\b\d{1,3}(?:\.\d{1,3}){3}\b/],
  ['IPv6', /(?:^|[^0-9a-z])(?:[0-9a-f]{1,4}:){2,}[0-9a-f]{0,4}(?![a-z])/i],
  ['typ relay', /typ\s+(?:relay|host|srflx|prflx)/i],
  ['candidate:', /candidate:/i],
  ['SDP a= line', /(?:^|\s)a=\S/m],
  ['port :NNNN', /:\d{2,5}\b/],
];

test('Call diagnostics after a real call: content, Copy, no leaks, no overflow, screenshots', async ({ browser, udp, browserName }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions and fake devices: Chromium only');
  mkdirSync(SHOTS, { recursive: true });
  const { a, b } = await pair(browser, udp, 'Alice', 'Bob', {
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
  });
  // call ids seen on the wire by the page being inspected
  const callIds = new Set<string>();
  a.page.on('websocket', (ws) => {
    const grab = (e: { payload: string | Buffer }) => {
      for (const m of String(e.payload).matchAll(/"callId":"([^"]+)"/g)) callIds.add(m[1]!);
    };
    ws.on('framesent', grab);
    ws.on('framereceived', grab);
  });
  await a.page.reload();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await hookPcs(a.page);
  await hookPcs(b.page);
  await ring(a, b);
  const t = Date.now();
  await answerButton(b).click();
  await connected(a, b, t, 15_000);
  await a.page.waitForTimeout(1500); // a measurable call (measuring pause, not a wait for state)
  await dialog(a).getByRole('button', { name: 'End call' }).click();
  await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
  await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  expect(callIds.size, 'a call id was observed on the wire').toBeGreaterThan(0);

  // the row lives in the lazy calls chunk: wait for it. Navigation is client-side (a reload would drop the in-memory log).
  const row = a.page.getByRole('button', { name: 'Call diagnostics' });
  await openSettingsFromMenu(a.page);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Call diagnostics' }).click();
  const panel = a.page.locator('.diag');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.diag-call')).toHaveCount(1);
  const text = await panel.innerText();
  expect(text).toMatch(/Ended\s*\n?\s*hangup/i);
  expect(text).toMatch(/Relay protocol\s*\n?\s*(udp|tcp|tls)\b/i);
  expect(text).toMatch(/First media after\s*\n?\s*\d+(\.\d)? ?(ms|s)\b/);

  const copyBtn = panel.getByRole('button', { name: 'Copy' });
  await copyBtn.click();
  await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await a.page.evaluate(() => navigator.clipboard.readText());
  expect(copied.length).toBeGreaterThan(20);
  expect(copied).toMatch(/hangup/i);

  const userIds = udp.sql('select id from users').split('\n').filter(Boolean);
  expect(userIds.length).toBe(2);
  const urlIds = [...a.page.url().matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{20,}/gi)].map((m) => m[0]);
  // By design (CALLS.md "Diagnostics") the ICE-server kinds keep the scheme, transport and the TURN SERVER's port, host stripped
  // (`turn:udp:3478`): that single public port is the only port allowed, and only in that form. Client ports must never appear.
  const turnPort = process.env.E2E_TURN_PORT!;
  expect(text).toContain(`turn:udp:${turnPort}`);
  const allowed = new RegExp(`turns?:(?:udp|tcp|tls):${turnPort}\\b`, 'g');
  for (const [label, s0] of [['panel text', text], ['copied text', copied]] as const) {
    const s = s0.replace(allowed, 'turn:KIND');
    for (const [what, re] of FORBIDDEN) expect(s, `${label} has no ${what}`).not.toMatch(re);
    for (const id of [...callIds, ...userIds, ...urlIds]) expect(s.toLowerCase(), `${label} has no id`).not.toContain(id.toLowerCase());
    for (const name of ['Alice', 'Bob']) expect(s, `${label} has no names`).not.toContain(name);
  }

  const overflow = () => a.page.evaluate(() => {
    const el = document.scrollingElement!;
    const wide = [...document.querySelectorAll('.diag *')].filter((n) => n.getBoundingClientRect().right > el.clientWidth + 1).map((n) => n.tagName + '.' + (n as HTMLElement).className);
    return { sw: el.scrollWidth, cw: el.clientWidth, wide: wide.slice(0, 5) };
  });
  for (const [vp, w, h] of [['desktop', 1280, 800], ['phone', 390, 844]] as const) {
    for (const scheme of ['dark', 'light'] as const) {
      await a.page.setViewportSize({ width: w, height: h });
      await a.page.emulateMedia({ colorScheme: scheme });
      await expect(panel).toBeVisible();
      const o = await overflow();
      expect(o.sw, `no horizontal overflow ${vp}/${scheme}: ${JSON.stringify(o)}`).toBeLessThanOrEqual(o.cw);
      expect(o.wide, `nothing in the panel sticks out ${vp}/${scheme}`).toEqual([]);
      await a.page.screenshot({ path: `${SHOTS}/diagnostics-${vp}-${scheme}.png` });
    }
  }
});
