import { type Page } from '@playwright/test';
import { expect, openSettingsFromMenu, pair, test, type User } from './fixtures';

/** A picture generated in the page: JPEG with a fake EXIF/GPS APP1 segment and a comment inserted after SOI (must not survive), 640x480, NOT square. */
async function makePhoto(p: Page, withExif: boolean): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await p.evaluate(async (exif) => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 640, 480);
    grad.addColorStop(0, '#e33');
    grad.addColorStop(1, '#33e');
    g.fillStyle = grad;
    g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#fff';
    for (let i = 0; i < 40; i++) g.fillRect((i * 37) % 600, (i * 53) % 440, 20, 20);
    const blob: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.95));
    let bytes = new Uint8Array(await blob.arrayBuffer());
    if (exif) {
      const mk = (marker: number, text: string): number[] => [0xff, marker, (text.length + 2) >> 8, (text.length + 2) & 255, ...[...text].map((ch) => ch.charCodeAt(0))];
      const extra = [...mk(0xe1, 'Exif\0\0SECRET-GPS-7731 lat=52.52 lon=13.40'), ...mk(0xfe, 'SECRET-COMMENT-7731')];
      bytes = new Uint8Array([0xff, 0xd8, ...extra, ...bytes.subarray(2)]);
    }
    let s = '';
    for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s);
  }, withExif);
  return { name: 'me.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

const menuBtn = (p: Page) => p.getByRole('button', { name: 'Open menu' });
const menu = (p: Page) => p.getByRole('dialog', { name: 'Menu' });
const editor = (p: Page) => p.getByRole('dialog', { name: 'Profile photo' });

async function setPhotoFromMenu(u: User, file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  const p = u.page;
  await menuBtn(p).click();
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), menu(p).getByRole('button', { name: /^(Add|Change) photo$/ }).click()]);
  await chooser.setFiles(file);
  await expect(editor(p)).toBeVisible();
  await expect(editor(p).locator('canvas')).toBeVisible(); // decoded
  await editor(p).getByRole('button', { name: 'Save' }).click();
  await expect(editor(p)).toHaveCount(0);
  await expect(p.locator('.toast', { hasText: 'Photo updated' })).toBeVisible();
}

test('set a photo from the side menu: peer sees it in the list and header; EXIF is gone; 128x128 JPEG; remove it; no console errors', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack);
  const errors: string[] = [];
  for (const u of [a, b]) u.page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // Bob's chat list: initials only, to begin with
  await b.page.goto('/');
  const bobRow = b.page.locator('.chatlist .row', { hasText: 'Alice' });
  await expect(bobRow).toBeVisible();
  await expect(bobRow.locator('img')).toHaveCount(0);

  const mobile = test.info().project.name.startsWith('mobile'); // phones show one pane: the list (with the menu button) or the chat
  if (mobile) await a.page.goto('/');
  await setPhotoFromMenu(a, await makePhoto(a.page, true));
  // Alice's own menu card shows it
  await expect(menu(a.page).locator('.drawer-profile img.avatar-img')).toBeVisible();

  // Bob: row and chat header show the photo
  const img = bobRow.locator('img.avatar-img');
  await expect(img).toBeVisible({ timeout: 20_000 });
  expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(128);
  expect(await img.getAttribute('alt')).toBe('');
  await bobRow.click();
  await expect(b.page.locator('.chat-bar .who img.avatar-img')).toBeVisible();

  // what was sent: a JPEG under the cap with no metadata segments and none of the secret strings
  const info = await b.page.locator('.chat-bar .who img.avatar-img').evaluate((i: HTMLImageElement) => {
    const src = i.src;
    const b64 = src.replace(/^data:image\/jpeg;base64,/, '');
    const bin = atob(b64);
    const markers: number[] = [];
    let k = 2;
    while (k + 3 < bin.length) {
      const m = bin.charCodeAt(k + 1);
      markers.push(m);
      if (m === 0xda) break;
      k += 2 + ((bin.charCodeAt(k + 2) << 8) | bin.charCodeAt(k + 3));
    }
    return { prefixOk: src.startsWith('data:image/jpeg;base64,'), len: b64.length, magic: bin.charCodeAt(0) === 0xff && bin.charCodeAt(1) === 0xd8, end: bin.charCodeAt(bin.length - 2) === 0xff && bin.charCodeAt(bin.length - 1) === 0xd9, markers, secret: /SECRET|Exif|GPS/.test(bin) };
  });
  expect(info.prefixOk && info.magic && info.end).toBe(true);
  expect(info.len).toBeLessThanOrEqual(24_000);
  expect(info.secret).toBe(false);
  expect(info.markers.filter((m) => (m >= 0xe1 && m <= 0xef) || m === 0xfe)).toEqual([]);

  // a reload on Bob's side keeps it (stored in his sealed contact record, not fetched from anywhere)
  await b.page.reload();
  if (mobile) await b.page.goto('/');
  await expect(b.page.locator('.chatlist .row', { hasText: 'Alice' }).locator('img.avatar-img')).toBeVisible({ timeout: 20_000 });

  // Alice removes it from Settings; Bob's avatar goes back to the initials
  await a.page.keyboard.press('Escape');
  await expect(menu(a.page)).toHaveCount(0);
  await openSettingsFromMenu(a.page);
  await a.page.getByRole('button', { name: 'Edit photo' }).click(); // the avatar opens the sheet: Choose / Colour photo / Remove
  await a.page.getByRole('dialog', { name: 'Edit photo' }).getByRole('button', { name: 'Remove photo' }).click();
  await expect(a.page.locator('.toast', { hasText: 'Photo removed' })).toBeVisible();
  await expect(b.page.locator('.chat-bar .who img.avatar-img')).toHaveCount(0, { timeout: 20_000 });
  if (mobile) await expect(b.page.locator('.chatlist .row', { hasText: 'Alice' }).locator('img')).toHaveCount(0, { timeout: 20_000 }); // phones: Bob is on the list, the removal arrives live
  await b.page.goto('/');
  await expect(b.page.locator('.chatlist .row', { hasText: 'Alice' }).locator('img')).toHaveCount(0, { timeout: 20_000 });

  expect(errors.filter((e) => !/Failed to load resource|net::ERR|due to access control/.test(e))).toEqual([]);
});

test('editor: keyboard, bad files are refused calmly, Cancel sends nothing; 320 px layout', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { viewport: { width: 320, height: 640 } });
  const p = a.page;
  await p.goto('/settings');

  // a non-image refused with a calm message, no editor left open
  const input = p.getByTestId('photo-input');
  await input.setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('definitely not a picture') });
  await expect(p.locator('.toast', { hasText: 'not a picture we can use' })).toBeVisible();
  await expect(editor(p)).toHaveCount(0);
  await expect(p.locator('.toast', { hasText: 'not a picture we can use' })).toHaveCount(0); // the first toast is gone: the next one is really the second refusal
  await input.setInputFiles({ name: 'doc.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(p.locator('.toast', { hasText: 'not a picture we can use' })).toBeVisible();
  await expect(editor(p)).toHaveCount(0); // the refused file's editor is closed before the real picture is chosen

  // a real picture at 320 px: the editor fits (no horizontal scroll), keyboard moves/zooms, Cancel closes without sending
  await input.setInputFiles(await makePhoto(p, false));
  await expect(editor(p)).toBeVisible();
  await expect(editor(p).locator('canvas')).toBeVisible();
  const box = await editor(p).locator('.card').boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const crop = editor(p).getByRole('group');
  await crop.focus();
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('+');
  await editor(p).getByRole('slider', { name: 'Zoom' }).fill('2');
  await editor(p).getByRole('button', { name: 'Cancel' }).click();
  await expect(editor(p)).toHaveCount(0);
  await p.getByRole('button', { name: 'Edit photo' }).click();
  await expect(p.getByRole('dialog', { name: 'Edit photo' }).getByRole('button', { name: 'Choose photo' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'Remove photo' })).toHaveCount(0); // no photo yet: nothing to remove
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog', { name: 'Edit photo' })).toHaveCount(0);

  // save with the keyboard only (Tab order: crop area -> zoom -> Save)
  await input.setInputFiles(await makePhoto(p, false));
  await expect(editor(p).locator('canvas')).toBeVisible();
  await editor(p).getByRole('button', { name: 'Save' }).focus();
  await p.keyboard.press('Enter');
  await expect(p.locator('.profile img.avatar-img')).toBeVisible();
  // Bob (also 320 px): the photo arrives live in the open chat first (so it is stored before his page is reloaded), then it shows in his list
  await expect(b.page.locator('.chat-bar .who img.avatar-img')).toBeVisible({ timeout: 20_000 });
  await b.page.goto('/');
  await expect(b.page.locator('.chatlist .row', { hasText: 'Alice' }).locator('img.avatar-img')).toBeVisible({ timeout: 20_000 });
});

test('dark theme: the photo editor and avatars render', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  const p = a.page;
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.goto('/settings');
  await p.getByTestId('photo-input').setInputFiles(await makePhoto(p, false));
  await expect(editor(p).locator('canvas')).toBeVisible();
  await editor(p).getByRole('button', { name: 'Save' }).click();
  await expect(p.locator('.profile img.avatar-img')).toBeVisible();
  await expect(p.locator('.toast', { hasText: 'Photo updated' })).toBeVisible(); // saved and sent: nothing is still loading when the page is left
  await p.goto('/');
  await expect(p.getByRole('button', { name: 'Open menu' })).toBeVisible();
});
