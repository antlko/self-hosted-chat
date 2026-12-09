/**
 * Calls e2e: the call details card (ADR-009). During a call (info button on the call screen, both sides) and after it (the call entry
 * in the chat history): friendly summary, collapsed technical details, no addresses/ports, persistence across a reload, the calm note for a
 * call that never connected, screenshots (desktop/phone x dark/light) into E2E_INFO_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { expect, pair, test as base } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, connected, dialog, hookPcs, ring } from './calls.helpers';
import type { Stack } from './stack';

const SHOTS = process.env.E2E_INFO_SHOTS ?? '/private/tmp/claude-501/s/918083657173/scratchpad/shots-callinfo';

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
  ['candidate type phrase', /typ\s+(?:relay|host|srflx|prflx)/i],
  ['candidate:', /candidate:/i],
  ['SDP a= line', /(?:^|\s)a=\S/m],
  // host:NNNN / :NNNN (a duration such as 1:05 has a digit before the colon, so it is not a port)
  ['port :NNNN', /[^\d]:\d{2,5}\b/],
];
const card = (u: { page: import('@playwright/test').Page }) => u.page.getByRole('dialog', { name: 'Call details' });

test('call details: live card on both sides, stored summary after hang-up and a reload, calm note for a declined call, screenshots', async ({ browser, udp, browserName }) => {
  test.skip(browserName !== 'chromium', 'fake devices and screenshots: Chromium only');
  mkdirSync(SHOTS, { recursive: true });
  const { a, b } = await pair(browser, udp, 'Alice', 'Bob', { viewport: { width: 1280, height: 800 }, permissions: ['microphone', 'camera'] });
  await hookPcs(a.page);
  await hookPcs(b.page);
  await ring(a, b);
  const t = Date.now();
  await answerButton(b).click();
  await connected(a, b, t, 15_000);

  // ---- during the call, both sides
  for (const u of [a, b]) {
    await dialog(u).getByRole('button', { name: 'Call details' }).click();
    const c = card(u);
    await expect(c.getByText('Encrypted between your devices')).toBeVisible();
    await expect(c.getByText(/^(Through a relay server|Direct connection)$/)).toBeVisible();
    await expect(c.getByText(/^Ping \d+ ms$/)).toBeVisible({ timeout: 10_000 });
    await expect(c.getByText(/^(Excellent|Good|Fair|Poor)$/)).toBeVisible();
    const tech = c.locator('details.ci-tech');
    expect(await tech.evaluate((d) => (d as HTMLDetailsElement).open), 'technical details start closed').toBe(false);
    await c.getByText('Technical details').click();
    const text = await tech.innerText();
    expect(text).toMatch(/Transport\s*\n?\s*(UDP|TCP|TLS)/);
    expect(text).toMatch(/Your side\s*\n?\s*(host|srflx|prflx|relay)/);
    expect(text).toMatch(/Other side\s*\n?\s*(host|srflx|prflx|relay)/);
    expect(text).toMatch(/Certificate matches the signed signalling\s*\n?\s*yes/);
    expect(text).toMatch(/Signalling\s*\n?\s*sealed and signed/);
    for (const [what, re] of FORBIDDEN) expect(await c.innerText(), `live card has no ${what}`).not.toMatch(re);
    if (u === a) {
      // live: the average ping keeps being fed (the card re-reads every second); it stays a number
      await expect(c.getByText(/^Ping \d+ ms$/)).toBeVisible();
      for (const [vp, w, h] of [['desktop', 1280, 800], ['phone', 390, 844]] as const) {
        for (const scheme of ['dark', 'light'] as const) {
          await a.page.setViewportSize({ width: w, height: h });
          await a.page.emulateMedia({ colorScheme: scheme });
          await expect(c).toBeVisible();
          const o = await a.page.evaluate(() => {
            const el = document.scrollingElement!;
            return { sw: el.scrollWidth, cw: el.clientWidth };
          });
          expect(o.sw, `no horizontal overflow ${vp}/${scheme}`).toBeLessThanOrEqual(o.cw);
          await a.page.screenshot({ path: `${SHOTS}/live-details-open-${vp}-${scheme}.png` });
          await tech.evaluate((d) => ((d as HTMLDetailsElement).open = false));
          await a.page.screenshot({ path: `${SHOTS}/live-summary-${vp}-${scheme}.png` });
          await tech.evaluate((d) => ((d as HTMLDetailsElement).open = true));
        }
      }
      await a.page.setViewportSize({ width: 1280, height: 800 });
    }
    await a.page.waitForTimeout(0);
    await c.getByRole('button', { name: 'Close' }).click();
    await expect(card(u)).toHaveCount(0);
  }

  await a.page.waitForTimeout(2500); // a measurable call (measuring pause: two aggregator samples)
  await dialog(a).getByRole('button', { name: 'End call' }).click();
  await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
  await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });

  // ---- after the call: the history entry opens the stored summary
  const open = async (u: typeof a): Promise<void> => {
    const bubble = u.page.locator('.call-bubble').last();
    await expect(bubble).toContainText(/Voice call · \d+:\d\d/);
    await expect(bubble).toHaveAttribute('role', 'button');
    await bubble.focus();
    await u.page.keyboard.press('Enter'); // keyboard operable
  };
  for (const u of [a, b]) {
    await open(u);
    const c = card(u);
    await expect(c.getByText('Encrypted between your devices')).toBeVisible({ timeout: 10_000 });
    await expect(c.getByText(/^Ping \d+ ms$/)).toBeVisible();
    await expect(c.getByText('Duration')).toBeVisible();
    await expect(c.getByText('Details are only kept on the device where the call happened.')).toBeVisible();
    await c.getByText('Technical details').click();
    const text = await c.innerText();
    expect(text).toMatch(/Transport\s*\n?\s*(UDP|TCP|TLS)/);
    for (const [what, re] of FORBIDDEN) expect(text, `final card has no ${what}`).not.toMatch(re);
    if (u === a) await a.page.screenshot({ path: `${SHOTS}/final-details-open-desktop-light.png` });
    await u.page.keyboard.press('Escape');
    await expect(card(u)).toHaveCount(0);
  }

  // ---- still there after a reload (sealed, device-local)
  await a.page.reload();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await open(a);
  await expect(card(a).getByText('Encrypted between your devices')).toBeVisible({ timeout: 15_000 });
  await expect(card(a).getByText(/^Ping \d+ ms$/)).toBeVisible();
  await a.page.keyboard.press('Escape');

  // the stored bytes are sealed: no readable summary field in the database rows
  const raw = await a.page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('callinfo');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const rows = await new Promise<unknown[]>((res) => (db.transaction('c').objectStore('c').getAll().onsuccess = (e) => res((e.target as IDBRequest).result)));
    db.close();
    return rows.map((r) => ({ keys: Object.keys(r as object), text: new TextDecoder('latin1').decode((r as { b: Uint8Array }).b) }));
  });
  expect(raw.length).toBe(1);
  expect(raw[0]!.keys.sort()).toEqual(['b', 't']);
  expect(raw[0]!.text).not.toMatch(/hangup|relay|opus|"v":1/);

  // ---- a call that never connected (declined): the card is a calm note
  await ring(a, b);
  await dialog(b).getByRole('button', { name: 'Decline' }).click();
  await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
  const declined = a.page.locator('.call-bubble').last();
  await expect(declined).toContainText('Declined');
  await declined.click();
  const c = card(a);
  await expect(c.getByText('Details are only kept on the device where the call happened.')).toBeVisible();
  await expect(c.locator('details')).toHaveCount(0);
  await a.page.screenshot({ path: `${SHOTS}/no-details-desktop-light.png` });
});
