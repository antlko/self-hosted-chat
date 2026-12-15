import { bubbles, createInvite, openSettingsFromMenu, expect, joinViaLink, newUser, pair, send, settled, test, watchPage } from './fixtures';

const openSettings = async (p: import('@playwright/test').Page) => {
  await openSettingsFromMenu(p);
  await expect(p.locator('.screen .settings')).toBeVisible();
};

test('language switch (ru, uk) applies at once, persists, times are 24 h', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await send(a, 'time check');
  await openSettings(a.page);
  await a.page.getByRole('radio', { name: 'Русский' }).click();
  await expect(a.page.getByRole('heading', { name: 'Настройки' })).toBeVisible();
  await a.page.getByRole('radio', { name: 'Українська' }).click();
  await expect(a.page.getByRole('heading', { name: 'Налаштування' })).toBeVisible();
  await a.page.getByRole('radio', { name: 'Русский' }).click();
  await a.page.getByRole('button', { name: 'Назад' }).click();
  await expect(a.page.getByRole('textbox', { name: 'Сообщение' })).toBeVisible();
  await expect(a.page.locator('.msg time').first()).toHaveText(/^\d{2}:\d{2}$/);
  await a.page.reload();
  await expect(a.page.getByRole('textbox', { name: 'Сообщение' })).toBeVisible();
  expect(await a.page.evaluate(() => document.documentElement.lang)).toBe('ru');
  await expect(a.page.locator('.row time').first()).toHaveText(/^\d{2}:\d{2}$/);
});

test('theme switch (Settings > Themes): dark, light, system', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  const themes = async () => {
    await openSettings(a.page);
    await a.page.getByRole('button', { name: 'Themes' }).click();
    await expect(a.page.getByRole('radio', { name: 'Light', exact: true })).toBeVisible();
  };
  await themes();
  const bg = () => a.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await a.page.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(a.page.locator('html')).toHaveAttribute('data-palette', 'light');
  const light = await bg();
  await a.page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).not.toBe(light);
  await a.page.reload();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await themes();
  await a.page.getByRole('radio', { name: /^System/ }).click();
  await expect(a.page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  await expect(a.page.locator('html')).toHaveAttribute('data-palette', 'system');
});

test('app lock: set, reload asks for the passphrase, wrong/right, lock now', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await send(a, 'secret');
  await openSettings(a.page);
  await a.page.locator('.screen').getByRole('button', { name: 'Set passphrase' }).click();
  await a.page.getByPlaceholder('New passphrase').fill('correct horse');
  await a.page.getByRole('button', { name: 'Save' }).click();
  await expect(a.page.getByRole('button', { name: 'Lock now' })).toBeVisible();
  await a.page.reload();
  const pass = a.page.getByLabel('Passphrase');
  await expect(pass).toBeVisible();
  await pass.fill('nope');
  await a.page.getByRole('button', { name: 'Unlock' }).click();
  await expect(a.page.getByRole('alert')).toHaveText('Wrong passphrase');
  await pass.fill('correct horse');
  await a.page.getByRole('button', { name: 'Unlock' }).click();
  await a.page.locator('.row').first().click();
  await expect(bubbles(a)).toHaveText(['secret']);
  await openSettings(a.page);
  await a.page.getByRole('button', { name: 'Lock now' }).click();
  await expect(a.page.getByLabel('Passphrase')).toBeVisible();
});

test('Lock now stops a playing voice message and revokes its decrypted media URL', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { permissions: ['microphone'] });
  test.skip(await a.page.evaluate(() => typeof MediaRecorder === 'undefined'), 'this browser build has no MediaRecorder (Playwright WebKit on Linux)');
  const mic = a.page.getByRole('button', { name: 'Voice message' });
  const box = (await mic.boundingBox())!;
  await a.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.page.mouse.down();
  await expect(a.page.locator('.rec')).toBeVisible({ timeout: 10_000 });
  await a.page.waitForTimeout(2500);
  await a.page.mouse.up();
  await expect(b.page.locator('.vb')).toHaveCount(1, { timeout: 30_000 });
  // Bob protects the app with a passphrase and plays the message (the shared <audio> is observed through a hook on `new Audio()`)
  await openSettings(b.page);
  await b.page.locator('.screen').getByRole('button', { name: 'Set passphrase' }).click();
  await b.page.getByPlaceholder('New passphrase').fill('correct horse');
  await b.page.getByRole('button', { name: 'Save' }).click();
  await expect(b.page.getByRole('button', { name: 'Lock now' })).toBeVisible();
  await b.page.getByRole('button', { name: 'Back', exact: true }).click();
  await b.page.evaluate(() => {
    const w = window as unknown as { __audios: HTMLAudioElement[]; __revoked: string[]; Audio: typeof Audio };
    w.__audios = [];
    w.__revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u: string) => (w.__revoked.push(u), revoke(u)); // the page's CSP forbids fetch(blob:), so revocation is observed here
    const Orig = w.Audio;
    w.Audio = function (...args: ConstructorParameters<typeof Audio>) {
      const el = new Orig(...args);
      w.__audios.push(el);
      return el;
    } as unknown as typeof Audio;
  });
  await b.page.locator('.vb-btn').click();
  await expect(b.page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 20_000 });
  const blobUrl = await b.page.evaluate(() => (window as unknown as { __audios: HTMLAudioElement[] }).__audios.map((x) => x.getAttribute('src') ?? '').find((x) => x.startsWith('blob:') && !x.includes('wav')) ?? (window as unknown as { __audios: HTMLAudioElement[] }).__audios[0]?.src ?? '');
  expect(blobUrl.startsWith('blob:')).toBe(true);
  expect(await b.page.evaluate((u) => (window as unknown as { __revoked: string[] }).__revoked.includes(u), blobUrl)).toBe(false); // alive while unlocked
  await openSettings(b.page);
  await b.page.getByRole('button', { name: 'Lock now' }).click();
  await expect(b.page.getByLabel('Passphrase')).toBeVisible();
  const after = await b.page.evaluate((u) => {
    const w = window as unknown as { __audios: HTMLAudioElement[]; __revoked: string[] };
    return { paused: w.__audios.every((x) => x.paused), blobSrc: w.__audios.some((x) => (x.getAttribute('src') ?? '').startsWith('blob:')), revoked: w.__revoked.includes(u) };
  }, blobUrl);
  expect(after).toEqual({ paused: true, blobSrc: false, revoked: true });
});

test('admin screen: registration mode, users, registration invite that really registers', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await openSettings(b.page);
  await expect(b.page.getByRole('heading', { name: 'Registration' })).toHaveCount(0); // not an admin
  await openSettings(a.page);
  await expect(a.page.getByRole('heading', { name: 'Registration' })).toBeVisible();
  const mode = () => a.page.evaluate(async () => (await (await fetch('/api/admin/registration')).json()).mode as string);
  await a.page.getByRole('radio', { name: 'Closed' }).click();
  await expect.poll(mode).toBe('closed');
  await a.page.getByRole('radio', { name: 'By invite' }).click();
  await expect.poll(mode).toBe('invite');
  await expect(a.page.locator('.screen .member')).toHaveCount(2);
  await expect(a.page.locator('.screen .member', { hasText: 'You' })).toBeVisible();
  await a.page.getByRole('button', { name: 'New registration invite' }).click();
  const link = await a.page.locator('.screen [data-link]').getAttribute('data-link');
  const c = await newUser(browser, stack, 'Carol');
  await joinViaLink(c, link!);
  await expect(c.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  // disable a user
  await a.page.locator('.screen .member', { hasText: /^(?!.*You).*$/ }).first().getByRole('button', { name: 'Disable' }).click();
  await expect(a.page.getByText('Disabled')).toBeVisible();
  void createInvite;
});

test('passive tab: a second page of the same profile is read-only behind one calm screen', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  const second = await a.ctx.newPage();
  watchPage(second, 'Alice-2');
  await second.goto('/');
  await expect(second.getByText('Open in another window')).toBeVisible();
  await expect(second.getByRole('button', { name: 'Use here' })).toBeVisible();
  await expect(second.getByRole('textbox')).toHaveCount(0);
  // the first page keeps working
  await send(a, 'still active');
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', /sent|delivered|read/);
  // hand over: when the first page goes away the engine promotes this one by itself
  await a.page.close();
  await expect(second.getByText('Open in another window')).toHaveCount(0);
  await expect(second.locator('.row')).toBeVisible();
  await second.locator('.row').first().click();
  await expect(second.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await settled(second);
});

test('"Use here": the second page takes the account over, the first turns passive, and a message from the second reaches the peer', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'from tab one');
  await expect(bubbles(b).last()).toHaveText('from tab one');
  const second = await a.ctx.newPage();
  watchPage(second, 'Alice-2');
  await second.goto('/');
  await expect(second.getByText('Open in another window')).toBeVisible();
  await second.getByRole('button', { name: 'Use here' }).click();
  // tab 2 is the active one now (chat list), tab 1 shows the passive screen by itself
  await expect(second.getByText('Open in another window')).toHaveCount(0);
  await expect(second.locator('.row')).toBeVisible();
  await expect(a.page.getByText('Open in another window')).toBeVisible();
  await expect(a.page.getByRole('button', { name: 'Use here' })).toBeVisible();
  await second.locator('.row').first().click();
  const box = second.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeVisible();
  await expect(second.locator('.msg .text').last()).toHaveText('from tab one'); // state written before the steal
  await box.fill('from tab two');
  await box.press('Enter');
  await expect(bubbles(b).last()).toHaveText('from tab two');
  await expect(second.locator('.msg.out .tick').last()).toHaveAttribute('data-status', /sent|delivered|read/);
  // and back: tab 1 takes it again, no reload needed
  await a.page.getByRole('button', { name: 'Use here' }).click();
  await expect(a.page.locator('.row')).toBeVisible();
  await expect(second.getByText('Open in another window')).toBeVisible();
  await settled(a.page);
  await settled(second);
});
