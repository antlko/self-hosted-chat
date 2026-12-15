import { expect, pair, test } from './fixtures';

// Round video recording stage: the circle is centred in the viewport over a backdrop, the controls sit below it, software zoom (the fake camera has no
// hardware zoom) and the recording ring. Chromium only (fake camera).
test('the recording circle is centred with controls below; ctrl+wheel zooms; the camera is not flipped when there is one camera; the take sends', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium has a fake camera');
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone', 'camera'] });
  const p = a.page;
  await p.getByRole('button', { name: 'Voice message' }).click();
  const mic = (await p.getByRole('button', { name: 'Video message' }).boundingBox())!;
  const x = mic.x + mic.width / 2;
  const y = mic.y + mic.height / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => p.locator('.vn-live video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0), { timeout: 10_000 }).toBe(true);
  await p.mouse.move(x, y - 100, { steps: 6 });
  await p.mouse.up();
  await expect(p.locator('.rec.locked')).toBeVisible();
  const vp = p.viewportSize()!;
  const d = (await p.locator('.vn-live .vn-disc').boundingBox())!;
  expect(Math.abs(d.x + d.width / 2 - vp.width / 2)).toBeLessThanOrEqual(2);
  expect(Math.abs(d.y + d.height / 2 - vp.height / 2)).toBeLessThanOrEqual(vp.height * 0.2); // centred column: the disc plus the controls under it
  expect(d.width).toBeGreaterThan(Math.min(vp.width * 0.72, 320) * 0.9 - 20);
  const stop = (await p.getByRole('button', { name: 'Stop recording' }).boundingBox())!;
  expect(stop.y).toBeGreaterThan(d.y + d.height);
  await expect(p.getByRole('button', { name: 'Switch camera' })).toHaveCount(0); // one fake camera
  // software zoom: ctrl+wheel over the circle
  await p.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
  await p.keyboard.down('Control');
  await p.mouse.wheel(0, -200);
  await p.keyboard.up('Control');
  await expect(p.locator('.vn-zoom')).toBeVisible();
  // the ring runs by itself (CSS animation)
  expect(await p.locator('.vn-ring-fg').evaluate((c) => getComputedStyle(c).animationName)).toBe('vn-ring');
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Stop recording' }).click();
  await expect(p.locator('.vn-play')).toBeVisible({ timeout: 10_000 });
  await p.locator('.vn-play').click();
  await expect.poll(() => p.locator('.vn-ring-fg').evaluate((c) => Number(c.getAttribute('stroke-dashoffset')))).toBeLessThan(2 * Math.PI * 98); // playback ring moves
  await p.locator('.rec-send').click();
  await expect(b.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
});
