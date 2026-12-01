import { expect, newUser, pair, test } from './fixtures';
import { makePeer, until } from './peer';

/** A chat with unread messages opens at the "New" divider (first unread in view); once read, the next open is at the bottom. */
test('opens at the first unread message, then at the bottom once read', async ({ browser, stack }, info) => {
  test.skip(info.project.name !== 'chromium');
  test.setTimeout(180_000);
  const peer = await makePeer(stack.url);
  await peer.engine.onboard({ setupToken: stack.setupToken, displayName: 'Seeder' });
  await peer.engine.start();
  const chatId = await peer.engine.createChat('direct');
  const inv = await peer.engine.createInvite(chatId);
  const b = await newUser(browser, stack, 'Reader');
  await b.page.goto(`/j#${inv.code}`);
  await b.page.getByLabel('Your name').fill('Reader');
  await b.page.getByRole('button', { name: 'Start' }).click();
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await until('peer sees reader', () => !peer.engine.getChat(chatId)?.waitingForJoin);
  const long = (n: number) => `message ${n} ${'lorem ipsum '.repeat(12)}`;
  for (let i = 1; i <= 30; i++) await peer.engine.sendText(chatId, long(i));
  await expect(b.page.locator('.msg .text', { hasText: /^message 30 / })).toBeVisible({ timeout: 60_000 });
  // leave the chat (back to the list) so the next messages are unread
  await b.page.goto('/');
  await expect(b.page.getByRole('link', { name: /Seeder/ }).first()).toBeVisible();
  for (let i = 31; i <= 45; i++) await peer.engine.sendText(chatId, long(i));
  await until('outbox flushed', async () => (await peer.engine.loadLatest(chatId, 1)).messages.every((m) => m.seq !== null), 60_000);
  await expect(b.page.locator('.row .badge, .badge').first()).toBeVisible({ timeout: 60_000 });

  await b.page.getByRole('link', { name: /Seeder/ }).first().click();
  const div = b.page.locator('.unread-div');
  await expect(div).toBeVisible({ timeout: 30_000 });
  await b.page.waitForTimeout(2500);
  const r = await b.page.evaluate(() => {
    const vl = document.querySelector<HTMLElement>('.vl')!.getBoundingClientRect();
    const d = document.querySelector<HTMLElement>('.unread-div')!.getBoundingClientRect();
    return { divTop: d.top - vl.top, vh: vl.height };
  });
  expect(r.divTop).toBeGreaterThanOrEqual(0);
  expect(r.divTop).toBeLessThan(r.vh / 2);
  await expect(b.page.locator('.msg .text', { hasText: /^message 31 / })).toBeVisible({ timeout: 15_000 });

  // read everything, leave, come back: the bottom
  await b.page.locator('[aria-label*="bottom" i], .to-bottom, .scroll-down').first().click({ timeout: 3000 }).catch(() => undefined);
  await b.page.waitForTimeout(1500);
  await b.page.goto('/');
  await b.page.getByRole('link', { name: /Seeder/ }).first().click();
  await expect(b.page.locator('.msg .text', { hasText: /^message 45 / })).toBeVisible({ timeout: 30_000 });
});

test('settings never scrolls sideways', async ({ browser, stack }, info) => {
  test.skip(info.project.name !== 'chromium');
  const { a } = await pair(browser, stack);
  await a.page.goto('/settings');
  await expect(a.page.locator('.screen-scroll')).toBeVisible();
  const r = await a.page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.screen-scroll')!;
    const wide = [...el.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).map((e) => `${e.tagName}.${e.className}:${Math.round(e.getBoundingClientRect().right)}`).slice(0, 8);
    return { sw: el.scrollWidth, cw: el.clientWidth, wide };
  });
  expect(r, `overflowing: ${r.wide.join(', ')}`).toMatchObject({ sw: r.cw });
});

/** Messages that arrive while another screen (settings) covers the mounted chat are unread: coming back shows the divider. */
test('unread divider after messages arrive while a screen covers the chat', async ({ browser, stack }, info) => {
  test.skip(info.project.name !== 'chromium');
  test.setTimeout(180_000);
  const peer = await makePeer(stack.url);
  await peer.engine.onboard({ setupToken: stack.setupToken, displayName: 'Seeder' });
  await peer.engine.start();
  const chatId = await peer.engine.createChat('direct');
  const inv = await peer.engine.createInvite(chatId);
  const b = await newUser(browser, stack, 'Reader');
  await b.page.goto(`/j#${inv.code}`);
  await b.page.getByLabel('Your name').fill('Reader');
  await b.page.getByRole('button', { name: 'Start' }).click();
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await until('peer sees reader', () => !peer.engine.getChat(chatId)?.waitingForJoin);
  const long = (n: number) => `message ${n} ${'lorem ipsum '.repeat(12)}`;
  for (let i = 1; i <= 20; i++) await peer.engine.sendText(chatId, long(i));
  await expect(b.page.locator('.msg .text', { hasText: /^message 20 / })).toBeVisible({ timeout: 60_000 });
  await b.page.evaluate(() => history.pushState({}, '', '/settings') );
  await b.page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
  await expect(b.page.locator('.screen-scroll')).toBeVisible();
  for (let i = 21; i <= 30; i++) await peer.engine.sendText(chatId, long(i));
  await until('flushed', async () => (await peer.engine.loadLatest(chatId, 1)).messages.every((m) => m.seq !== null), 60_000);
  await b.page.waitForTimeout(1500);
  await b.page.goBack();
  await expect(b.page.locator('.unread-div')).toBeVisible({ timeout: 15_000 });
  await b.page.waitForTimeout(1200);
  const top = await b.page.evaluate(() => {
    const vl = document.querySelector<HTMLElement>('.vl')!.getBoundingClientRect();
    return document.querySelector<HTMLElement>('.unread-div')!.getBoundingClientRect().top - vl.top;
  });
  expect(top).toBeGreaterThanOrEqual(0);
});
