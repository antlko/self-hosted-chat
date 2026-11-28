import { expect, pair, test } from './fixtures';

// Firefox does not know the 'microphone' permission name (hence the conditional below).
// Chromium: its own fake capture device (the launch flags are in playwright.config.ts: Linux WebKit refuses Chromium flags and does not start).
// WebKit: a synthetic stream (e2e/syntheticMedia.ts, installed by fixtures.ts newUser).

test('hold to record sends; B plays it; slide-left cancels; tap locks', async ({ browser, stack, browserName }, info) => {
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
  // tap locks, then send
  await a.page.mouse.click(cx, cy);
  await expect(a.page.locator('.rec.locked')).toBeVisible({ timeout: 10_000 });
  await a.page.waitForTimeout(1500);
  await a.page.locator('.rec-send').click();
  await expect(b.page.locator('.vb')).toHaveCount(2, { timeout: 30_000 });
});

test('microphone denied shows one calm line', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
  await a.page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await a.page.getByRole('button', { name: 'Voice message' }).click();
  await expect(a.page.getByText('Microphone is off. Allow it in browser settings.')).toBeVisible();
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
