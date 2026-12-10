/**
 * Camera switched on in the middle of an AUDIO call, from either side, through a real coturn relay (calls.globalSetup.ts).
 * The audio keeps flowing, the other side starts showing real video (videoWidth > 0) and the timer keeps running.
 * Run: npx playwright test -c playwright.calls.config.ts e2e/camera.calls.spec.ts --project=chromium --project=webkit
 */
import { closeContexts, expect, pair, test, type User } from './fixtures';
import { startCallStack } from './calls.stack';
import { hookPcs, net } from './calls.helpers';

const dialog = (u: User) => u.page.getByRole('dialog');
const status = (u: User) => dialog(u).getByRole('status');
const remoteWidth = (u: User) => u.page.evaluate(() => (document.querySelector('.call-remote') as HTMLVideoElement | null)?.videoWidth ?? 0);

test('audio call: A switches the camera on, then B does; both see video and the call never drops', async ({ browser }) => {
  test.setTimeout(180_000);
  const stack = await startCallStack('udp');
  try {
    const { a, b } = await pair(browser, stack);
    await hookPcs(a.page);
    await hookPcs(b.page);
    await a.page.locator('.chat-bar').getByRole('button', { name: 'Voice call' }).click();
    await expect(status(b)).toHaveText('Incoming call');
    await dialog(b).getByRole('button', { name: 'Answer' }).click();
    for (const u of [a, b]) await expect(status(u)).toHaveText(/^\d+:\d\d$/, { timeout: 30_000 });
    // an audio call: no picture anywhere, and a camera button
    expect(await remoteWidth(a)).toBe(0);
    await expect(dialog(a).getByRole('button', { name: 'Camera on' })).toBeVisible();

    // A turns the camera on: B starts receiving video
    await dialog(a).getByRole('button', { name: 'Camera on' }).click();
    await expect.poll(() => remoteWidth(b), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(b.page.locator('.call.has-video')).toBeVisible();
    // B now has the video controls and no camera of its own yet (the toggle reads "Camera on")
    await expect(dialog(b).getByRole('button', { name: 'Camera on' })).toBeVisible();

    // B turns its camera on: A starts receiving video too
    await dialog(b).getByRole('button', { name: 'Camera on' }).click();
    await expect.poll(() => remoteWidth(a), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(dialog(b).getByRole('button', { name: 'Camera off' })).toBeVisible();

    // still one call, still connected, media still flowing in both directions
    for (const u of [a, b]) {
      await expect(status(u)).toHaveText(/^\d+:\d\d$/);
      const n1 = await net(u.page);
      await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
    }
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await closeContexts();
    await stack.stop();
  }
});

test('audio call: the CALLEE switches the camera on first; the caller sees it without doing anything', async ({ browser }) => {
  test.setTimeout(180_000);
  const stack = await startCallStack('udp');
  try {
    const { a, b } = await pair(browser, stack);
    await a.page.locator('.chat-bar').getByRole('button', { name: 'Voice call' }).click();
    await expect(status(b)).toHaveText('Incoming call');
    await dialog(b).getByRole('button', { name: 'Answer' }).click();
    for (const u of [a, b]) await expect(status(u)).toHaveText(/^\d+:\d\d$/, { timeout: 30_000 });
    await dialog(b).getByRole('button', { name: 'Camera on' }).click();
    await expect.poll(() => remoteWidth(a), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(a.page.locator('.call.has-video')).toBeVisible();
    for (const u of [a, b]) await expect(status(u)).toHaveText(/^\d+:\d\d$/);
    await dialog(b).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await closeContexts();
    await stack.stop();
  }
});
