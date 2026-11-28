import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, pair, test, type User } from './fixtures';

/** Noisy 3000x2000 JPEG made in the browser, then tagged EXIF orientation 6 + fake GPS text (spliced in Node). */
async function bigJpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 3000;
    c.height = 2000;
    const x = c.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 3000, 2000);
    g.addColorStop(0, '#d33');
    g.addColorStop(1, '#36c');
    x.fillStyle = g;
    x.fillRect(0, 0, 3000, 2000);
    for (let i = 0; i < 4000; i++) {
      x.fillStyle = `hsl(${(i * 37) % 360} 70% 50% / .6)`;
      x.fillRect((i * 7919) % 3000, (i * 104729) % 2000, 30 + (i % 50), 30 + (i % 40));
    }
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.95));
    const u = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const jpeg = Buffer.from(b64, 'base64');
  const gps = Buffer.from('GPS-SECRET-55.75N-37.61E');
  const tiff = Buffer.concat([Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]), gps]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload, jpeg.subarray(2)]);
}

async function attach(u: User, kind: 'Photo' | 'File', file: { name: string; mimeType: string; buffer: Buffer }[]) {
  await u.page.getByRole('button', { name: 'Attach' }).click();
  const chooser = u.page.waitForEvent('filechooser');
  await u.page.getByRole('menuitem', { name: kind }).click();
  await (await chooser).setFiles(file);
}

test('photo as photo (compressed, EXIF stripped, upright) and as file (byte-identical) from A to B', async ({ browser, stack }, info) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const orig = await bigJpeg(a.page);
  let upBytes = 0;
  a.page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/media')) upBytes += (r.postDataBuffer() ?? Buffer.alloc(0)).length;
  });
  await attach(a, 'Photo', [{ name: 'big.jpg', mimeType: 'image/jpeg', buffer: orig }]);
  await expect(a.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
  await a.page.getByPlaceholder('Add a caption').fill('hello photo');
  await a.page.getByRole('button', { name: 'Send' }).click();
  // B: thumbnail first, then the full image
  await expect(b.page.locator('.pb .pt-thumb').first()).toBeVisible({ timeout: 30_000 });
  await expect(b.page.locator('.pb .pt.loaded .pt-full')).toBeVisible({ timeout: 30_000 });
  await expect(b.page.locator('.pb-cap')).toHaveText('hello photo');
  const dims = await b.page.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('.pt-full')!;
    return { w: img.naturalWidth, h: img.naturalHeight };
  });
  expect([dims.w, dims.h]).toEqual([1067, 1600]); // orientation 6 applied once, long side 1600
  const sent = upBytes; // ciphertext ~ plaintext size (+16 B per 64 KiB)
  expect(sent).toBeLessThan(orig.length * 0.5);
  info.annotations.push({ type: 'photo bytes', description: `original ${orig.length} -> uploaded ${sent} (${((sent / orig.length) * 100).toFixed(1)}%)` });
  await expect(a.page.locator('.msg.out .pb')).toHaveCount(1);
  // viewer: open, Escape closes
  await b.page.locator('.pb .pt').first().click();
  await expect(b.page.locator('.vw')).toBeVisible();
  await b.page.keyboard.press('Escape');
  await expect(b.page.locator('.vw')).toHaveCount(0);

  // as file: original bytes
  await attach(a, 'File', [{ name: 'orig.jpg', mimeType: 'image/jpeg', buffer: orig }]);
  await expect(a.page.locator('.pv-file')).toBeVisible();
  await a.page.getByRole('button', { name: 'Send' }).click();
  const fb = b.page.locator('.fb').first();
  await expect(fb).toContainText('orig.jpg', { timeout: 30_000 });
  const dl = b.page.waitForEvent('download');
  await fb.click();
  const path = await (await dl).path();
  expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(createHash('sha256').update(orig).digest('hex'));
});

test('album of 3 with swipe/keys and double-tap zoom in the viewer', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const one = await bigJpeg(a.page);
  await attach(a, 'Photo', [1, 2, 3].map((i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer: one })));
  await expect(a.page.locator('.pv-thumb-wrap')).toHaveCount(3);
  await expect(a.page.locator('.pv-skel')).toHaveCount(0, { timeout: 60_000 });
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(b.page.locator('.pb .pt.loaded')).toHaveCount(3, { timeout: 60_000 });
  await b.page.locator('.pb .pt').first().click();
  await expect(b.page.locator('.vw-count')).toHaveText('1 / 3');
  await b.page.keyboard.press('ArrowRight');
  await expect(b.page.locator('.vw-count')).toHaveText('2 / 3');
  const img = b.page.locator('.vw-slide:not([aria-hidden]) .vw-stage');
  await img.dblclick();
  await expect.poll(() => b.page.locator('.vw-slide:not([aria-hidden]) .vw-img').evaluate((e) => (e as HTMLElement).style.transform)).toContain('scale(2.5)');
  await b.page.keyboard.press('Escape');
  await expect(b.page.locator('.vw')).toHaveCount(0);
});

test('offline: photo retries when the network returns and appears exactly once', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const jpg = await bigJpeg(a.page);
  a.net.off();
  // WebKit does not always route the upload fetch through the context route: cut the network at the browser level too
  await a.ctx.setOffline(true);
  await attach(a, 'Photo', [{ name: 'o.jpg', mimeType: 'image/jpeg', buffer: jpg }]);
  await expect(a.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page.locator('.chip.st-waiting')).toBeVisible({ timeout: 20_000 });
  a.net.on();
  await a.ctx.setOffline(false);
  await a.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(b.page.locator('.pb')).toHaveCount(1, { timeout: 60_000 });
  await expect(a.page.locator('.chip')).toHaveCount(0);
  await a.page.waitForTimeout(1500);
  await expect(b.page.locator('.pb')).toHaveCount(1);
  await expect(a.page.locator('.msg.out .pb')).toHaveCount(1);
});

