import { mkdirSync } from 'node:fs';
import { type Page } from '@playwright/test';
import { expect, pair, send, shot, test, type User } from './fixtures';

/** ADR-007: one background for both people in a direct chat, announced by a service line. Screenshots: E2E_SHOTS=<dir> (set by the run). */
const SHOTS = process.env.E2E_SHOTS;
const snap = async (p: Page, name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await shot(p, `${SHOTS}/${name}.png`);
};

const lines = (u: User) => u.page.locator('.msglist .wp-line');
const layer = (u: User) => u.page.locator('.chat-stage > .wp');
const msgOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${text}$`) }) });

/** What the layer paints: the same strings on both sides mean the same background and effects. */
const look = (u: User) =>
  layer(u).evaluate((wp) => {
    const art = wp.querySelector('.wp-slot:last-child .wp-art') as HTMLElement | null;
    const dim = wp.querySelector('.wp-dim') as HTMLElement | null;
    return { kind: wp.getAttribute('data-wp'), // a preset is identified by its id (the mesh colour points move with each message, locally, so pixels may differ), a photo by its CSS background
      image: art ? `${art.dataset.id ?? ''}|${getComputedStyle(art).backgroundImage}` : '', filter: art ? getComputedStyle(art).filter : '', dim: dim ? getComputedStyle(dim).opacity : '0' };
  });

const openBackground = async (u: User): Promise<void> => {
  await u.page.locator('.chat-bar .who').click();
  await u.page.getByRole('button', { name: 'Chat background' }).click();
  await expect(u.page.getByRole('radiogroup', { name: 'Backgrounds' })).toBeVisible();
};
/** Apply closes the picker (back to the chat info); one more Back returns to the chat. */
const applyAndLeave = async (u: User): Promise<void> => {
  await u.page.getByRole('button', { name: 'Apply' }).click();
  await expect(u.page.getByRole('radiogroup', { name: 'Backgrounds' })).toHaveCount(0);
  await u.page.locator('.screen:not(.leaving) .screen-body').getByRole('button', { name: 'Back', exact: true }).click();
  await expect(u.page.locator('.screen-body')).toHaveCount(0);
};
const choose = async (u: User, preset: string, blur?: string, dim?: string): Promise<void> => {
  await openBackground(u);
  await u.page.getByRole('radio', { name: preset, exact: true }).click();
  if (blur) await u.page.getByLabel('Blur').fill(blur);
  if (dim) await u.page.getByLabel('Dim').fill(dim);
};

async function makeJpeg(p: Page): Promise<Buffer> {
  const b64 = await p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 800;
    const g = c.getContext('2d')!;
    g.fillStyle = '#c0392b';
    g.fillRect(0, 0, 1200, 800);
    const blob: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
    let s = '';
    for (const x of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(x);
    return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

test('shared chat background: Apply for both -> service line + same layer on both sides, live; B changes it back; for-me and photos stay local; reload converges; the line is inert', async ({ browser, stack }) => {
  test.setTimeout(170_000);
  const { a, b } = await pair(browser, stack);
  const wire: string[] = [];
  const uploads: string[] = [];
  a.page.on('request', (r) => {
    wire.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`);
    if (r.method() === 'POST' && /\/api\/media/.test(r.url())) uploads.push(r.url());
  });
  a.page.on('websocket', (ws) => {
    ws.on('framesent', (f) => wire.push(String(f.payload)));
    ws.on('framereceived', (f) => wire.push(String(f.payload)));
  });

  await send(a, 'Hello Bob');
  await send(b, 'Hello Alice');
  await expect(msgOf(a, 'Hello Alice')).toBeVisible();
  await expect(msgOf(b, 'Hello Bob')).toBeVisible();
  await expect(layer(a)).toHaveCount(0);
  await expect(layer(b)).toHaveCount(0);

  // A: draft with live preview; "For both" is on; nothing is sent until Apply
  await choose(a, 'Aurora', '40', '25');
  await expect(a.page.getByRole('switch', { name: 'For both' })).toBeChecked();
  await expect(a.page.getByTestId('wp-preview').locator('.wp-art')).toHaveCSS('filter', /blur\(5\.6px\)/);
  await snap(a.page, 'a-picker-apply-desktop');
  await a.page.waitForTimeout(500);
  await expect(lines(b)).toHaveCount(0);
  await applyAndLeave(a);

  // both see the line and the same background + effects, without a reload
  await expect(lines(a)).toHaveText(['You changed the chat background']);
  await expect(lines(b)).toHaveText(['Alice changed the chat background']);
  await expect(layer(a)).toHaveAttribute('data-wp', 'preset');
  await expect(layer(b)).toHaveAttribute('data-wp', 'preset', { timeout: 15_000 });
  const la = await look(a);
  expect(la.filter).toContain('blur(5.6px)');
  expect(la.dim).toBe('0.25');
  expect(await look(b)).toEqual(la);
  await expect(lines(b).locator('bdi')).toHaveText('Alice');
  await snap(a.page, 'a-line-desktop');
  await snap(b.page, 'b-peer-view-desktop');

  // B changes it (the draft starts from the shared value); both converge on the new one, each line from its own point of view
  await choose(b, 'Sky');
  await expect(b.page.getByRole('switch', { name: 'For both' })).toBeChecked();
  await applyAndLeave(b);
  await expect(lines(b)).toHaveText(['Alice changed the chat background', 'You changed the chat background']);
  await expect(lines(a)).toHaveText(['You changed the chat background', 'Bob changed the chat background'], { timeout: 15_000 });
  await expect.poll(async () => (await look(a)).image).toBe((await look(b)).image);
  const sky = await look(a);
  expect(sky.image).not.toBe(la.image);
  expect(await look(b)).toEqual(sky);
  expect(sky.dim).toBe('0.25'); // B kept the effects of the draft it started from

  // "For me only": changes only my side, sends nothing (a text sent afterwards arrives after any row that would have been sent)
  await choose(a, 'Mint');
  await a.page.getByRole('switch', { name: 'For both' }).uncheck();
  await expect(a.page.getByTestId('wp-hint')).toHaveText('Only on this device');
  await applyAndLeave(a);
  await expect.poll(async () => (await look(a)).image).not.toBe(sky.image);
  await send(a, 'marker 1');
  await expect(msgOf(b, 'marker 1')).toBeVisible();
  await expect(lines(b)).toHaveCount(2);
  await expect(lines(a)).toHaveCount(2);
  expect(await look(b)).toEqual(sky);

  // a photo with "For both" switched off stays on this device: no upload, no row on the peer
  await openBackground(a);
  await a.page.getByTestId('wp-file').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(a.page) });
  await expect(a.page.getByRole('radio', { name: 'Your photo' })).toHaveAttribute('aria-checked', 'true');
  await expect(a.page.getByRole('switch', { name: 'For both' })).toBeChecked(); // a photo can be shared now (default on)
  await a.page.getByRole('switch', { name: 'For both' }).uncheck();
  await expect(a.page.getByTestId('wp-hint')).toHaveText('Only on this device');
  await applyAndLeave(a);
  await expect(layer(a)).toHaveAttribute('data-wp', 'photo');
  await send(a, 'marker 2');
  await expect(msgOf(b, 'marker 2')).toBeVisible();
  await expect(lines(b)).toHaveCount(2);
  await expect(lines(a)).toHaveCount(2);
  expect(await look(b)).toEqual(sky);
  expect(uploads).toEqual([]);
  expect(wire.join('\n')).not.toMatch(/wallpaper|aurora|mint|"blur"|\bdim\b/i); // only the sealed body ever crossed the wire
  expect(wire.join('\n').length).toBeGreaterThan(100); // the capture was live

  // reload both: the shared value persists on B, my photo on A; a later shared change replaces my override on A
  await a.page.reload();
  await b.page.reload();
  await expect(msgOf(a, 'marker 2')).toBeVisible({ timeout: 20_000 });
  await expect(msgOf(b, 'marker 2')).toBeVisible({ timeout: 20_000 });
  await expect(layer(a)).toHaveAttribute('data-wp', 'photo', { timeout: 15_000 });
  await expect.poll(async () => (await look(b)).image, { timeout: 15_000 }).toBe(sky.image);
  await expect(lines(a)).toHaveCount(2);
  await expect(lines(b)).toHaveCount(2);
  await choose(b, 'Dusk');
  await applyAndLeave(b);
  await expect(layer(a)).toHaveAttribute('data-wp', 'preset', { timeout: 15_000 });
  await expect.poll(async () => (await look(a)).image).toBe((await look(b)).image);
  await expect(lines(a)).toHaveCount(3);
  await a.page.reload();
  await expect(layer(a)).toHaveAttribute('data-wp', 'preset', { timeout: 15_000 });
  await expect.poll(async () => (await look(a)).image).toBe((await look(b)).image);

  // the line is inert: no menu, no heart, no selection, no focus stop
  const line = lines(a).last();
  await line.scrollIntoViewIfNeeded();
  await line.click({ button: 'right' });
  await line.click();
  await line.hover();
  await expect(a.page.getByRole('menu')).toHaveCount(0);
  await expect(line.locator('.rx-heart')).toHaveCount(0);
  expect(await a.page.locator('.rx-heart').evaluateAll((els) => els.filter((e) => getComputedStyle(e).opacity !== '0').length)).toBe(0); // hovering the line shows no heart anywhere
  await expect(line.locator('button, a, input, [tabindex]')).toHaveCount(0);
  await msgOf(a, 'marker 1').locator('.bubble').click({ button: 'right' });
  await a.page.getByRole('menuitem', { name: 'Select' }).click();
  await expect(a.page.getByRole('button', { name: 'Delete 1' })).toBeVisible();
  await line.click();
  await expect(a.page.getByRole('button', { name: 'Delete 1' })).toBeVisible(); // the line did not join the selection
  
  await expect(line.locator('.sel-check')).toHaveCount(0);
  await a.page.keyboard.press('Escape');
  await expect(a.page.locator('.sel-check')).toHaveCount(0);
});

test('shared photo background: A applies a photo for both, B downloads it once and sees it; a reload of B shows it with no /api/media request', async ({ browser, stack }) => {
  test.setTimeout(170_000);
  const { a, b } = await pair(browser, stack);
  const mediaGets = (u: User): string[] => {
    const urls: string[] = [];
    u.page.on('request', (r) => {
      if (r.method() === 'GET' && /\/api\/media\/[0-9a-f-]{36}$/.test(new URL(r.url()).pathname)) urls.push(r.url());
    });
    return urls;
  };
  const uploads: string[] = [];
  let uploadedBytes = 0;
  a.page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/media/.test(r.url())) {
      uploads.push(r.url());
      uploadedBytes += r.postDataBuffer()?.length ?? 0;
    }
  });
  const aGets = mediaGets(a);
  const bGets = mediaGets(b);

  await send(a, 'Hello Bob');
  await expect(msgOf(b, 'Hello Bob')).toBeVisible();
  await openBackground(a);
  await a.page.getByTestId('wp-file').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(a.page) });
  await expect(a.page.getByRole('radio', { name: 'Your photo' })).toHaveAttribute('aria-checked', 'true');
  await expect(a.page.getByRole('switch', { name: 'For both' })).toBeChecked();
  await expect(a.page.getByRole('switch', { name: 'For both' })).toBeEnabled();
  await a.page.getByLabel('Dim').fill('20');
  await snap(a.page, 'a-picker-photo-both');
  await applyAndLeave(a);

  // A: the photo is shown at once from the bytes this device already has (nothing is downloaded); one upload happened
  await expect(layer(a)).toHaveAttribute('data-wp', 'photo', { timeout: 15_000 });
  await expect(lines(a)).toHaveText(['You changed the chat background']);
  expect(uploads.length).toBeGreaterThan(0);
  // B: the line, then the photo (downloaded once, decrypted, kept)
  await expect(lines(b)).toHaveText(['Alice changed the chat background'], { timeout: 15_000 });
  await expect(layer(b)).toHaveAttribute('data-wp', 'photo', { timeout: 30_000 });
  const art = (u: User) => layer(u).locator('.wp-slot:last-child .wp-art').evaluate((el) => getComputedStyle(el).backgroundImage);
  await expect.poll(() => art(b), { timeout: 15_000 }).toMatch(/^url\("blob:/);
  expect(await art(a)).toMatch(/^url\("blob:/);
  expect(bGets.length).toBe(1);
  expect(aGets).toEqual([]);
  expect(uploadedBytes).toBeGreaterThan(1000); // the photo itself went up encrypted, and it is small (blob: pages cannot fetch() their own object URLs under the CSP)
  expect(uploadedBytes).toBeLessThanOrEqual(300_000 + 4096);
  await snap(b.page, 'b-peer-photo');

  // a reload of B: the photo comes from the on-device cache, no request for any media at all
  const before = bGets.length;
  const media: string[] = [];
  b.page.on('request', (r) => {
    if (/\/api\/media/.test(new URL(r.url()).pathname)) media.push(`${r.method()} ${r.url()}`);
  });
  await b.page.reload();
  await expect(msgOf(b, 'Hello Bob')).toBeVisible({ timeout: 20_000 });
  await expect(layer(b)).toHaveAttribute('data-wp', 'photo', { timeout: 20_000 });
  await expect.poll(() => art(b)).toMatch(/^url\("blob:/);
  await b.page.waitForTimeout(1500); // a late catch-up would have fetched by now
  expect(media).toEqual([]);
  expect(bGets.length).toBe(before);

  // a later shared preset replaces the photo on both sides
  await choose(b, 'Sky');
  await applyAndLeave(b);
  await expect(layer(a)).toHaveAttribute('data-wp', 'preset', { timeout: 15_000 });
  await expect(layer(b)).toHaveAttribute('data-wp', 'preset');
});

test('shared background on a phone, dark and light: line, picker with Apply and For both, peer view', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack);
  for (const u of [a, b]) await u.page.setViewportSize({ width: 390, height: 780 });
  await send(a, 'Hi');
  await expect(msgOf(b, 'Hi')).toBeVisible();
  await choose(a, 'Ocean', '20', '10');
  await expect(a.page.getByRole('button', { name: 'Apply' })).toBeEnabled();
  await a.page.getByRole('button', { name: 'Apply' }).scrollIntoViewIfNeeded();
  await snap(a.page, 'a-picker-apply-phone');
  await applyAndLeave(a);
  await expect(lines(a)).toHaveText(['You changed the chat background']);
  await expect(lines(b)).toHaveText(['Alice changed the chat background']);
  for (const scheme of ['light', 'dark'] as const) {
    for (const u of [a, b]) await u.page.emulateMedia({ colorScheme: scheme });
    await snap(a.page, `a-line-phone-${scheme}`);
    await snap(b.page, `b-peer-view-phone-${scheme}`);
  }
  // a phone user can reach and tap the line without anything opening; the row never overflows sideways
  const box = await lines(b).first().boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  await lines(b).first().tap().catch(() => lines(b).first().click());
  await expect(b.page.getByRole('menu')).toHaveCount(0);
});
