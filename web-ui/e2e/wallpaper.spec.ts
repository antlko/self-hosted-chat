import { type Page } from '@playwright/test';
import { expect, createInvite, joinViaLink, newUser, pair, send, shot, test, type User } from './fixtures';

/** Set E2E_SHOTS=<dir> to also save screenshots of the main states. */
const SHOTS = process.env.E2E_SHOTS;
const snap = async (p: Page, name: string): Promise<void> => {
  if (SHOTS) await shot(p, `${SHOTS}/${name}.png`);
};

async function makeJpeg(p: Page): Promise<Buffer> {
  const b64 = await p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 2400;
    c.height = 1600;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 2400, 1600);
    grad.addColorStop(0, '#ff8a3d');
    grad.addColorStop(0.5, '#e03a7a');
    grad.addColorStop(1, '#3a4ae0');
    g.fillStyle = grad;
    g.fillRect(0, 0, 2400, 1600);
    g.fillStyle = 'rgba(255,255,255,.7)';
    for (let i = 0; i < 400; i++) g.fillRect((i * 97) % 2300, (i * 61) % 1500, 40 + (i % 5) * 10, 40);
    const blob: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.95));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

const openBackground = async (p: Page): Promise<void> => {
  await p.locator('.chat-bar .who').click();
  await p.getByRole('button', { name: 'Chat background' }).click();
  await expect(p.getByRole('radiogroup', { name: 'Backgrounds' })).toBeVisible();
};
const closePicker = async (p: Page): Promise<void> => {
  const back = p.locator('.screen:not(.leaving) .screen-body').getByRole('button', { name: 'Back', exact: true });
  await back.click(); // picker -> profile
  await expect(p.getByRole('radiogroup', { name: 'Backgrounds' })).toHaveCount(0);
  await back.click(); // profile -> chat
  await expect(p.locator('.screen-body')).toHaveCount(0);
};
const layer = (p: Page) => p.locator('.chat-body .wp');

/** Stored row of the wallpaper database for any chat, read from the page. */
const rawRows = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<{ key: string; s: number; p: number; sText: string }[]>((resolve, reject) => {
        const r = indexedDB.open('wallpaper');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const st = r.result.transaction('w').objectStore('w');
          const keys = st.getAllKeys();
          const vals = st.getAll();
          vals.onsuccess = () =>
            resolve(
              (vals.result as { s: Uint8Array; p?: Uint8Array }[]).map((v, i) => ({
                key: String((keys.result as IDBValidKey[])[i]),
                s: v.s.length,
                p: v.p?.length ?? 0,
                sText: new TextDecoder('latin1').decode(v.s),
              })),
            );
        };
      }),
  );

test('chat background: pick, blur/dim, persist, per-chat, reset, custom photo, sealed at rest, nothing on the wire', async ({ browser, stack }) => {
  test.setTimeout(170_000);
  const { a, b } = await pair(browser, stack);
  const c: User = await newUser(browser, stack, 'Carol');
  const wire: string[] = [];
  a.page.on('request', (r) => wire.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
  a.page.on('websocket', (ws) => {
    ws.on('framesent', (f) => wire.push(String(f.payload)));
    ws.on('framereceived', (f) => wire.push(String(f.payload)));
  });

  // a second chat for the isolation check
  const link = await createInvite(a);
  await joinViaLink(c, link);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();

  await a.page.goto('/');
  await a.page.locator('.chatlist .row', { hasText: 'Bob' }).click();
  await send(a, 'Hello Bob');
  await send(b, 'Hello Alice');
  await expect(a.page.locator('.msg', { hasText: 'Hello Alice' })).toBeVisible();
  await expect(layer(a.page)).toHaveCount(0); // default: plain
  await snap(a.page, '01-default');

  // picker
  await openBackground(a.page);
  const radios = a.page.getByRole('radio');
  await expect(radios.first()).toHaveAttribute('aria-checked', 'true'); // "No background"
  await a.page.getByRole('radio', { name: 'Aurora' }).click();
  const prev = a.page.getByTestId('wp-preview');
  await expect(prev.locator('.wp-art')).toBeVisible();
  await a.page.getByLabel('Blur').fill('40');
  await a.page.getByLabel('Dim').fill('25');
  await expect(prev.locator('.wp-art')).toHaveCSS('filter', /blur\(5\.6px\)/);
  await expect(prev.locator('.wp-dim')).toHaveCSS('opacity', '0.25');
  await expect(prev).toHaveAttribute('aria-hidden', 'true');
  await a.page.getByRole('radio', { name: 'Aurora' }).focus();
  await snap(a.page, '02-picker-aurora');
  await closePicker(a.page);

  // the chat shows it, on its own static layer behind the list
  await expect(layer(a.page)).toBeVisible();
  const info = await a.page.evaluate(() => {
    const wp = document.querySelector('.chat-body .wp') as HTMLElement;
    const art = wp.querySelector('.wp-art') as HTMLElement;
    const list = document.querySelector('.chat-body .msglist') as HTMLElement;
    const cs = getComputedStyle(wp);
    return {
      pe: cs.pointerEvents,
      pos: cs.position,
      z: cs.zIndex,
      contain: cs.contain,
      filter: getComputedStyle(art).filter,
      animation: getComputedStyle(art).animationName,
      transition: getComputedStyle(art).transitionDuration,
      bg: getComputedStyle(art).backgroundImage.slice(0, 40),
      // the list is a later sibling, so it paints above the layer
      order: wp.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING ? 'before-list' : 'after-list',
    };
  });
  expect(info).toMatchObject({ pe: 'none', pos: 'absolute', z: '0', animation: 'none', order: 'before-list' });
  expect(info.contain).toContain('strict');
  expect(info.filter).toContain('blur(');
  expect(info.bg).toContain('url(');
  await snap(a.page, '03-chat-aurora');

  // bubbles are opaque (readable): background colour alpha 1
  const alpha = await a.page.locator('.bubble').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(alpha).not.toMatch(/rgba\(.*, 0(\.\d+)?\)/);

  // typing and clicking still reach the list and composer (layer is not in the way)
  await send(a, 'still works');
  await expect(a.page.locator('.msg', { hasText: 'still works' })).toBeVisible();

  // reload: persists (sealed record read back with the account key)
  await a.page.reload();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(layer(a.page)).toBeVisible({ timeout: 15_000 });

  // a different chat is unaffected
  if (a.page.viewportSize()!.width >= 700) {
    await a.page.locator('.chatlist .row', { hasText: 'Carol' }).click();
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(layer(a.page)).toHaveCount(0);
    await a.page.locator('.chatlist .row', { hasText: 'Bob' }).click();
    await expect(layer(a.page)).toBeVisible();
  }

  // dark and light themes, then a phone width
  await a.page.emulateMedia({ colorScheme: 'dark' });
  await snap(a.page, '04-chat-aurora-dark');
  await a.page.emulateMedia({ colorScheme: 'light' });
  await snap(a.page, '05-chat-aurora-light');
  await a.page.setViewportSize({ width: 390, height: 780 });
  await snap(a.page, '06-chat-aurora-phone');
  await a.page.setViewportSize({ width: 1280, height: 800 });

  // custom photo (2400x1600 in: stored <= 1280 px, <= 300 KB, sealed)
  await openBackground(a.page);
  const photo = await makeJpeg(a.page);
  await a.page.getByTestId('wp-file').setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(a.page.getByRole('radio', { name: 'Your photo' })).toHaveAttribute('aria-checked', 'true');
  await a.page.getByLabel('Blur').fill('30');
  await a.page.getByLabel('Dim').fill('35');
  await snap(a.page, '07-picker-photo');
  await closePicker(a.page);
  await expect(a.page.locator('.chat-body .wp[data-wp="photo"]')).toBeVisible();
  await snap(a.page, '08-chat-photo');
  const rows = await expect.poll(async () => (await rawRows(a.page)).find((r) => r.p > 0)?.p ?? 0).toBeGreaterThan(0).then(() => rawRows(a.page));
  const row = rows.find((r) => r.p > 0)!;
  expect(row.p).toBeLessThan(300_000 + 200);
  expect(rows.length).toBe(1); // Carol's chat has none
  expect(row.sText).not.toContain('photo'); // sealed: the settings JSON is not readable at rest
  expect(row.sText).not.toContain('"blur"');

  // reset
  await openBackground(a.page);
  await a.page.getByRole('button', { name: 'Reset to default' }).click();
  await closePicker(a.page);
  await expect(layer(a.page)).toHaveCount(0);
  await expect.poll(async () => (await rawRows(a.page)).length).toBe(0);

  // nothing about the wallpaper was ever sent or received (HTTP, WebSocket)
  const all = wire.join('\n');
  expect(all).not.toMatch(/wallpaper|aurora|"blur"|\bdim\b/i);
  expect(all.length).toBeGreaterThan(100); // the capture was live
});
