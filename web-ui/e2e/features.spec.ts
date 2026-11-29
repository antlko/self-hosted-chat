import { bubbles, createInvite, expect, joinViaLink, newUser, pair, send, settled, test, watchPage } from './fixtures';

const openSettings = async (p: import('@playwright/test').Page) => {
  await p.getByRole('button', { name: /^(Settings|Настройки|Налаштування)$/ }).click();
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

test('theme switch: dark, light, system', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await openSettings(a.page);
  const bg = () => a.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await a.page.getByRole('radio', { name: 'Light' }).click();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'light');
  const light = await bg();
  await a.page.getByRole('radio', { name: 'Dark' }).click();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).not.toBe(light);
  await a.page.reload();
  await expect(a.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await openSettings(a.page);
  await a.page.getByRole('radio', { name: 'System' }).click();
  await expect(a.page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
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
