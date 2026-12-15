import { expect, pair, settled, test } from './fixtures';
import { denyMicrophone } from './denyMic';
import { watchText } from './observe';
import type { Page } from '@playwright/test';

/** ADR-015: a tap on the mic now switches mic <-> camera. A locked voice recording is started by holding and sliding up (70 px). */
async function holdAndLock(p: Page, cx: number, cy: number): Promise<void> {
  await p.mouse.move(cx, cy);
  await p.mouse.down();
  await expect(p.locator('.rec')).toBeVisible({ timeout: 10_000 });
  await p.mouse.move(cx, cy - 100, { steps: 6 });
  await p.mouse.up();
}

// Firefox does not know the 'microphone' permission name (hence the conditional below).
// Chromium: its own fake capture device (the launch flags are in playwright.config.ts: Linux WebKit refuses Chromium flags and does not start).
// WebKit: a synthetic stream (e2e/syntheticMedia.ts, installed by fixtures.ts newUser).

test('hold to record sends; B plays it; slide-left cancels; slide-up locks', async ({ browser, stack, browserName }, info) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: browserName === 'firefox' ? [] : ['microphone'] });
  test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
  let upBytes = 0;
  a.page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/media')) upBytes += (r.postDataBuffer() ?? Buffer.alloc(0)).length;
  });
  const mic = a.page.getByRole('button', { name: 'Voice message' });
  const box = (await mic.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // cancel by sliding left
  await a.page.mouse.move(cx, cy);
  await a.page.mouse.down();
  await expect(a.page.locator('.rec')).toBeVisible({ timeout: 10_000 });
  await a.page.mouse.move(cx - 150, cy, { steps: 8 });
  await a.page.mouse.up();
  await expect(a.page.locator('.rec')).toHaveCount(0);
  expect(upBytes).toBe(0);
  // hold ~3.5 s and release: sent
  await a.page.mouse.move(cx, cy);
  await a.page.mouse.down();
  await expect(a.page.locator('.rec')).toBeVisible();
  await a.page.waitForTimeout(3500);
  await a.page.mouse.up();
  await expect(b.page.locator('.vb')).toHaveCount(1, { timeout: 30_000 });
  const perMin = (upBytes / 3.5) * 60;
  info.annotations.push({ type: 'voice bytes/min', description: `${Math.round(perMin)} B/min (${upBytes} B for ~3.5 s)` });
  await b.page.locator('.vb-btn').click();
  await expect(b.page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 20_000 });
  await expect(b.page.locator('.vb-rate')).toBeVisible();
  await b.page.locator('.vb-rate').click();
  await expect(b.page.locator('.vb-rate')).toHaveText('1.5×');
  // hold + slide up locks, then send
  await holdAndLock(a.page, cx, cy);
  await expect(a.page.locator('.rec.locked')).toBeVisible({ timeout: 10_000 });
  await a.page.waitForTimeout(1500);
  await a.page.locator('.rec-send').click();
  await expect(b.page.locator('.vb')).toHaveCount(2, { timeout: 30_000 });
});

test('microphone denied shows one calm line', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
  await denyMicrophone(a.page);
  // the toast lives 2.8 s: observe it instead of polling for it (a slow machine can poll past it)
  const shown = await watchText(a.page, '.toast', 'Microphone is off. Allow it in browser settings.');
  const mb = (await a.page.getByRole('button', { name: 'Voice message' }).boundingBox())!;
  await a.page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await a.page.mouse.down(); // a hold opens the device (a tap would only switch to the camera)
  await expect.poll(shown).toBe(1); // one calm line, once
  await a.page.mouse.up();
  await expect(a.page.locator('.rec')).toHaveCount(0);
});

test('webm/opus voice plays on a browser that cannot play it natively (WASM Opus fallback)', async ({ browser, stack, browserName }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: browserName === 'firefox' ? [] : ['microphone'] });
  test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
  // A records webm/opus (as old Android does); B behaves like iOS 16.4-18.3: <audio> cannot play webm
  await a.page.evaluate(() => {
    const orig = MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported = (t: string) => !t.includes('mp4') && orig(t);
  });
  await b.page.evaluate(() => {
    const orig = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (t: string) {
      return /webm|opus/i.test(t) ? '' : orig.call(this, t);
    };
  });
  const mic = a.page.getByRole('button', { name: 'Voice message' });
  const box = (await mic.boundingBox())!;
  await a.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.page.mouse.down();
  await expect(a.page.locator('.rec')).toBeVisible({ timeout: 10_000 });
  await a.page.waitForTimeout(2500);
  await a.page.mouse.up();
  await expect(b.page.locator('.vb')).toHaveCount(1, { timeout: 30_000 });
  await expect(b.page.locator('.vb-note')).toHaveCount(0); // not "can't play here": the fallback takes over
  await b.page.locator('.vb-btn').click();
  await expect(b.page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => b.page.locator('.vb-wave').getAttribute('aria-valuenow').then(Number), { timeout: 10_000 }).toBeGreaterThan(0);
});

// Layout regression: the recording strip is the message field (same box), and its round send button sits exactly where the normal send / mic button sits,
// with equal space on all four sides. Mobile viewport, LTR and RTL.
for (const dir of ['ltr', 'rtl'] as const) {
  test(`recording strip matches the field and the send button (${dir})`, async ({ browser, stack, browserName }) => {
    test.setTimeout(120_000);
    const { a } = await pair(browser, stack, 'Alice', 'Bob', { permissions: browserName === 'firefox' ? [] : ['microphone'], viewport: { width: 390, height: 844 } });
    test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
    const p = a.page;
    if (dir === 'rtl') await p.evaluate(() => (document.documentElement.dir = 'rtl'));
    const rect = (sel: string) =>
      p.evaluate((q) => {
        const b = document.querySelector(q)!.getBoundingClientRect();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      }, sel);
    const near = (x: { x: number; y: number; w: number; h: number }, y: { x: number; y: number; w: number; h: number }) => {
      for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(x[k] - y[k]), `${k}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`).toBeLessThanOrEqual(1);
    };
    const field = await rect('.composer .field');
    const mic = await rect('.mic');
    const mb = (await p.getByRole('button', { name: 'Voice message' }).boundingBox())!;
    await holdAndLock(p, mb.x + mb.width / 2, mb.y + mb.height / 2);
    await expect(p.locator('.rec.locked')).toBeVisible({ timeout: 10_000 });
    await settled(p); // the strip fades in and the send button pops in
    near(await rect('.rec'), field); // no jump: same box as the field
    const send = await rect('.rec-send');
    near(send, mic); // same slot and size as the idle mic button (= the normal send button)
    // concentric inside the pill: equal inset above, below and at the end edge
    const inset = { top: send.y - field.y, bottom: field.y + field.h - (send.y + send.h), end: dir === 'ltr' ? field.x + field.w - (send.x + send.w) : send.x - field.x };
    expect(Math.abs(inset.top - inset.bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(inset.top - inset.end)).toBeLessThanOrEqual(1);
    // the strip's contents are vertically centred
    const mid = (r: { y: number; h: number }) => r.y + r.h / 2;
    for (const sel of ['.rec-dot', '.rec-time', '.rec-wave']) expect(Math.abs(mid(await rect(sel)) - mid(field)), sel).toBeLessThanOrEqual(1.5);
    await p.locator('.rec-trash').click();
    await expect(p.locator('.rec')).toHaveCount(0);
    // the normal send button (after typing) occupies the same slot
    await p.getByRole('textbox', { name: 'Message' }).fill('hi');
    await expect(p.locator('.composer .send')).toBeVisible();
    await settled(p);
    near(await rect('.composer .send'), mic);
    near(await rect('.composer .field'), field);
  });
}
