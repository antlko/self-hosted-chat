import type { BrowserContext } from '@playwright/test';
import qrcode from 'qrcode-generator';
import { expect, newUser, test } from './fixtures';

/**
 * Replaces getUserMedia with a canvas that shows a real QR code of `text` (module matrix computed here in Node, drawn page-side), so the
 * whole path is exercised in every browser: camera stream -> frame -> jsQR -> parse -> next step. The created tracks are kept on
 * `window.__camTracks` to prove the camera is switched off afterwards. `deny` makes the camera refuse like a blocked permission.
 */
async function fakeCamera(ctx: BrowserContext, text: string, deny = false): Promise<void> {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const rows = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (q.isDark(r, c) ? 1 : 0)));
  await ctx.addInitScript(
    ({ rows, deny }) => {
      const md = navigator.mediaDevices as MediaDevices | undefined;
      if (!md) return;
      (window as unknown as { __camTracks: MediaStreamTrack[] }).__camTracks = [];
      const getUserMedia = async () => {
        if (deny) throw new DOMException('denied', 'NotAllowedError');
        const W = 640;
        const H = 480;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const g = canvas.getContext('2d')!;
        const cell = Math.floor(Math.min(W, H) / (rows.length + 8));
        const size = cell * rows.length;
        const x0 = Math.floor((W - size) / 2);
        const y0 = Math.floor((H - size) / 2);
        let t = 0;
        const draw = () => {
          g.fillStyle = '#fff';
          g.fillRect(0, 0, W, H);
          g.fillStyle = '#000';
          rows.forEach((row, r) => row.forEach((on, c) => on && g.fillRect(x0 + c * cell, y0 + r * cell, cell, cell)));
          g.fillStyle = t++ % 2 ? '#fefefe' : '#fdfdfd'; // a changing corner pixel keeps frames flowing (captureStream emits on change)
          g.fillRect(0, 0, 2, 2);
        };
        draw();
        const timer = setInterval(draw, 60);
        const stream = (canvas as HTMLCanvasElement & { captureStream(f?: number): MediaStream }).captureStream(15);
        const track = stream.getVideoTracks()[0]!;
        const stop = track.stop.bind(track);
        track.stop = () => {
          clearInterval(timer);
          stop();
        };
        (window as unknown as { __camTracks: MediaStreamTrack[] }).__camTracks.push(track);
        return stream;
      };
      // prototype AND instance, like syntheticMedia.ts (WebKit may hand out another wrapper later)
      for (const target of [Object.getPrototypeOf(md) as object, md]) Object.defineProperty(target, 'getUserMedia', { value: getUserMedia, writable: true, configurable: true });
    },
    { rows, deny },
  );
}

const camerasOff = (p: import('@playwright/test').Page) => p.evaluate(() => (window as unknown as { __camTracks: MediaStreamTrack[] }).__camTracks.every((t) => t.readyState === 'ended'));

test('scanning the setup QR code on the first screen goes straight to "Your name"; the camera is switched off', async ({ browser, stack }) => {
  const u = await newUser(browser, stack, 'Alice');
  await fakeCamera(u.ctx, `${stack.url}/setup#${stack.setupToken}`);
  await u.page.goto('/');
  await u.page.getByRole('button', { name: 'Start' }).click();
  await u.page.getByRole('button', { name: 'Scan QR code' }).click();
  await expect(u.page.getByLabel('Your name')).toBeVisible({ timeout: 20_000 });
  await expect(u.page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => camerasOff(u.page)).toBe(true);
  expect(await u.page.evaluate(() => (window as unknown as { __camTracks: unknown[] }).__camTracks.length)).toBe(1);
  // and it really registers with the scanned token
  await u.page.getByLabel('Your name').fill('Alice');
  await u.page.getByRole('button', { name: 'Start' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' }).first()).toBeVisible();
});

test('a QR code that is not an invite is refused with a hint; Close returns to the link field and switches the camera off', async ({ browser, stack }) => {
  const u = await newUser(browser, stack, 'Alice');
  await fakeCamera(u.ctx, 'https://example.com/pay?x=1');
  await u.page.goto('/');
  await u.page.getByRole('button', { name: 'Start' }).click(); // landing page -> invite-link step
  const scan = u.page.getByRole('button', { name: 'Scan QR code' });
  await scan.click();
  const dlg = u.page.getByRole('dialog', { name: 'Scan the QR code' });
  await expect(dlg.getByRole('status')).toHaveText('This QR code is not an invite', { timeout: 20_000 });
  await expect(u.page.getByLabel('Your name')).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(scan).toBeFocused();
  await expect.poll(() => camerasOff(u.page)).toBe(true);
  await expect(u.page.getByLabel('Invite link')).toBeVisible();
});

test('a blocked camera explains what to do and does not break the page', async ({ browser, stack }) => {
  const u = await newUser(browser, stack, 'Alice');
  await fakeCamera(u.ctx, 'unused', true);
  await u.page.goto('/');
  await u.page.getByRole('button', { name: 'Start' }).click();
  await u.page.getByRole('button', { name: 'Scan QR code' }).click();
  await expect(u.page.getByRole('dialog').getByRole('status')).toContainText('The camera is blocked');
  await u.page.keyboard.press('Escape');
  await expect(u.page.getByRole('dialog')).toHaveCount(0);
  await u.page.getByLabel('Invite link').fill(`${stack.url}/setup#${stack.setupToken}`);
  await u.page.getByRole('button', { name: 'Continue' }).click();
  await expect(u.page.getByLabel('Your name')).toBeVisible();
});
