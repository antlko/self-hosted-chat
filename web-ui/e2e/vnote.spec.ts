import type { Page } from '@playwright/test';
import { expect, pair, settled, test } from './fixtures';

// Round video messages (ADR-015). Chromium runs with its own fake camera + microphone (launch flags in playwright.config.ts).
// WebKit has no fake camera: only the mode switch / morph, its persistence and the mic mode are checked there.

/** Counts getUserMedia calls and remembers every stream, so "no device was opened" and "every track was stopped" can be asserted. */
async function spy(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __gum: { calls: number; streams: MediaStream[] } };
    w.__gum = { calls: 0, streams: [] };
    const md = navigator.mediaDevices;
    const proto = Object.getPrototypeOf(md) as MediaDevices;
    const orig = proto.getUserMedia.bind(md);
    Object.defineProperty(proto, 'getUserMedia', {
      configurable: true,
      writable: true,
      value: async (c?: MediaStreamConstraints) => {
        w.__gum.calls++;
        const s = await orig(c);
        w.__gum.streams.push(s);
        return s;
      },
    });
  });
}
const gum = (p: Page) => p.evaluate(() => (window as unknown as { __gum: { calls: number } }).__gum.calls);
const live = (p: Page) => p.evaluate(() => (window as unknown as { __gum: { streams: MediaStream[] } }).__gum.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
const canVideo = (p: Page) => p.evaluate(() => typeof MediaRecorder !== 'undefined' && ['video/mp4', 'video/webm'].some((m) => MediaRecorder.isTypeSupported?.(m)));
const centre = async (p: Page, name: string) => {
  const b = (await p.getByRole('button', { name }).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('a tap switches mic <-> camera with a morph, opens no device, and the choice survives a reload', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  await spy(a.page);
  const p = a.page;
  const mic = p.getByRole('button', { name: 'Voice message' });
  await expect(mic).toBeVisible();
  if (!(await canVideo(p))) {
    // no video MediaRecorder here: mic only, the tap does nothing visible and never opens a device
    await mic.click();
    await expect(p.getByRole('button', { name: 'Voice message' })).toBeVisible();
    expect(await gum(p)).toBe(0);
    return;
  }
  await mic.click();
  const cam = p.getByRole('button', { name: 'Video message' });
  await expect(cam).toBeVisible();
  await expect(p.locator('.toast', { hasText: 'Hold to record video' })).toBeVisible(); // the one-time hint
  await settled(p);
  // the camera icon is the visible one, the mic icon is faded out
  expect(await cam.locator('.mic-ico.on svg').count()).toBe(1);
  expect(await cam.locator('.mic-ico:not(.on)').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect(await gum(p)).toBe(0); // switching never touches the camera or the microphone
  await cam.click(); // back and forth, still nothing opened
  await expect(p.getByRole('button', { name: 'Voice message' })).toBeVisible();
  await p.getByRole('button', { name: 'Voice message' }).click();
  await expect(cam).toBeVisible();
  expect(await gum(p)).toBe(0);
  // keyboard: Enter switches
  await cam.focus();
  await p.keyboard.press('Enter');
  await expect(p.getByRole('button', { name: 'Voice message' })).toBeVisible();
  await p.keyboard.press('Enter');
  await expect(cam).toBeVisible();
  // remembered
  await p.reload();
  await expect(p.getByRole('button', { name: 'Video message' })).toBeVisible({ timeout: 20_000 });
});

test('prefers-reduced-motion: the switch cross-fades without any movement', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  const p = a.page;
  test.skip(!(await canVideo(p)), 'no video recording in this browser');
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.getByRole('button', { name: 'Voice message' }).click();
  const hidden = p.locator('.mic-ico:not(.on)');
  await expect(hidden).toHaveCount(1);
  expect(await hidden.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
});

test('hold records a round video, B sees a circle bubble and plays it; the camera is released', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium has a fake camera (WebKit: manual)');
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  await spy(a.page);
  const p = a.page;
  await p.getByRole('button', { name: 'Voice message' }).click(); // tap -> camera
  const { x, y } = await centre(p, 'Video message');
  expect(await gum(p)).toBe(0);
  // a press shorter than 250 ms is a tap (switches back), never a recording
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.waitForTimeout(100);
  await p.mouse.up();
  await expect(p.getByRole('button', { name: 'Voice message' })).toBeVisible();
  expect(await gum(p)).toBe(0);
  await p.getByRole('button', { name: 'Voice message' }).click();
  // hold: the camera opens only now
  await p.mouse.move(x, y);
  await p.mouse.down();
  await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
  expect(await gum(p)).toBe(1);
  await expect.poll(() => p.locator('.vn-live video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0), { timeout: 10_000 }).toBe(true); // live preview is drawing
  await expect(p.locator('.vn-live .vn-spin')).toHaveCount(0);
  expect(await p.locator('.vn-live video').evaluate((v) => getComputedStyle(v).transform)).not.toBe('none'); // mirrored for the sender
  await p.waitForTimeout(1800);
  await p.mouse.up();
  await expect(p.locator('.rec')).toHaveCount(0);
  await expect.poll(() => live(p)).toBe(0); // camera and microphone indicators off
  // B receives a circle and plays it with sound
  await expect(b.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
  await expect(a.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
  const disc = await b.page.locator('.vn .vn-disc').evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight, r: getComputedStyle(el).borderRadius }));
  expect(Math.abs(disc.w - disc.h)).toBeLessThanOrEqual(1);
  expect(disc.r).toBe('50%');
  expect(await b.page.locator('.vn video').evaluate((v: HTMLVideoElement) => v.paused && !v.autoplay)).toBe(true); // no autoplay
  await b.page.locator('.vn-btn').click();
  await expect.poll(() => b.page.locator('.vn video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0 && !v.muted), { timeout: 20_000 }).toBe(true);
  await expect(b.page.locator('.vn-ring-fg')).toHaveCSS('opacity', '1');
  // the sender can play her own copy too
  await a.page.locator('.vn-btn').click();
  await expect.poll(() => a.page.locator('.vn video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
});

test('slide up locks a round video; review plays it; Delete discards; nothing stays open', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium has a fake camera (WebKit: manual)');
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  await spy(a.page);
  const p = a.page;
  await p.getByRole('button', { name: 'Voice message' }).click();
  const { x, y } = await centre(p, 'Video message');
  await p.mouse.move(x, y);
  await p.mouse.down();
  await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
  await p.mouse.move(x, y - 100, { steps: 6 });
  await p.mouse.up();
  await expect(p.locator('.rec.locked')).toBeVisible();
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Delete recording' }).click();
  await expect(p.locator('.rec')).toHaveCount(0);
  await expect.poll(() => live(p)).toBe(0);
  // record again, lock, send from the locked strip
  await p.mouse.move(x, y);
  await p.mouse.down();
  await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
  await p.mouse.move(x, y - 100, { steps: 6 });
  await p.mouse.up();
  await p.waitForTimeout(1500);
  await p.locator('.rec-send').click();
  await expect(b.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => live(p)).toBe(0);
});

test('keyboard: Space held records locked; the camera is released when the tab goes to the background', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium has a fake camera (WebKit: manual)');
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  await spy(a.page);
  const p = a.page;
  await p.getByRole('button', { name: 'Voice message' }).click();
  const cam = p.getByRole('button', { name: 'Video message' });
  await cam.focus();
  await p.keyboard.down(' ');
  await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
  await p.keyboard.up(' ');
  await expect(p.locator('.rec.locked')).toBeVisible();
  await expect(p.locator('.rec-send')).toBeFocused();
  expect(await live(p)).toBeGreaterThan(0);
  await p.waitForTimeout(1500); // a take shorter than 1 s is an accidental press and is discarded, so let it grow past MIN_VNOTE_SEC first
  // the page going to the background (call, app switch) stops the capture at once and keeps the take for review
  await p.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => live(p)).toBe(0);
  await expect(p.locator('.rec-dot.off')).toBeVisible();
});

test('permission denied for the camera: one clear line, the mode stays on the camera', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'uses the Chromium capture stack');
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone'] }); // camera NOT granted: the fake-UI flag would accept a prompt, so refuse in the page
  const p = a.page;
  await p.evaluate(() => {
    const proto = Object.getPrototypeOf(navigator.mediaDevices) as object;
    Object.defineProperty(proto, 'getUserMedia', { configurable: true, writable: true, value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) });
  });
  await p.getByRole('button', { name: 'Voice message' }).click();
  const { x, y } = await centre(p, 'Video message');
  await p.mouse.move(x, y);
  await p.mouse.down();
  await expect(p.locator('.toast', { hasText: 'Camera or microphone is off. Allow them in browser settings.' })).toBeVisible({ timeout: 10_000 });
  await p.mouse.up();
  await expect(p.locator('.rec')).toHaveCount(0);
  await expect(p.getByRole('button', { name: 'Video message' })).toBeVisible();
});

// Screenshots for the review (dark, desktop + 375 px). Only when asked:  VNOTE_SHOTS_DIR=/path npx playwright test e2e/vnote.spec.ts -g screenshots
for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['375', { width: 375, height: 740 }]] as const) {
  test(`screenshots ${name}`, async ({ browser, stack, browserName }) => {
    test.skip(!process.env.VNOTE_SHOTS_DIR || browserName !== 'chromium', 'only when VNOTE_SHOTS_DIR is set');
    test.setTimeout(120_000);
    const dir = process.env.VNOTE_SHOTS_DIR!;
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'], viewport, colorScheme: 'dark' });
    const p = a.page;
    await p.getByRole('button', { name: 'Voice message' }).click();
    await settled(p);
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${dir}/cam-icon-${name}.png` });
    const { x, y } = await centre(p, 'Video message');
    await p.mouse.move(x, y);
    await p.mouse.down();
    await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => p.locator('.vn-live video').evaluate((v: HTMLVideoElement) => v.readyState >= 2)).toBe(true);
    await p.waitForTimeout(1600);
    await p.mouse.move(x - 40, y, { steps: 4 });
    await p.screenshot({ path: `${dir}/recording-${name}.png` });
    await p.mouse.move(x, y, { steps: 4 });
    await p.mouse.move(x, y - 100, { steps: 6 });
    await p.mouse.up();
    await p.waitForTimeout(1200);
    await p.screenshot({ path: `${dir}/review-locked-${name}.png` });
    await p.locator('.rec-send').click();
    await expect(b.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
    await expect(p.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
    await p.waitForTimeout(500);
    await p.screenshot({ path: `${dir}/bubble-${name}.png` });
  });
}
