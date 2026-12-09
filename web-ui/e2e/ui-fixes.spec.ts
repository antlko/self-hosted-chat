import { expect, openSettingsFromMenu, pair, send, shot, test, settled } from './fixtures';

const SHOTS = process.env.UI_SHOTS ?? '';
const snap = async (page: import('@playwright/test').Page, name: string) => {
  if (SHOTS) await shot(page, `${SHOTS}/${name}.png`);
};

test('chat list: no action labels at rest; the row menu is an opaque card', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  const { a, b } = await pair(browser, stack);
  await send(b, 'hello there');
  const row = a.page.locator('.chatlist .row').first();
  await expect(row).toContainText('hello there');
  await expect(a.page.getByText('Archive', { exact: true })).toHaveCount(0);
  await expect(a.page.getByText('Delete chat', { exact: true })).toHaveCount(0);
  await row.click({ button: 'right' });
  const menu = a.page.getByRole('menu', { name: 'Actions' });
  await expect(menu).toBeVisible();
  await snap(a.page, 'after-row-menu');
  const bg = await menu.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).not.toBe('rgba(0, 0, 0, 0)');
  await a.page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(a.page.getByText('Archive', { exact: true })).toHaveCount(0);
});

test('message list: the date separator is an in-flow divider and never overlaps a bubble', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  // message timestamps come from the server clock, so several days are built by repeating the rendered day (the DOM and CSS are the real ones)
  for (let i = 0; i < 6; i++) await send(a, `a fairly long message number ${i} that fills a bubble `.repeat(2).trim());
  await expect(a.page.locator('.msg .text')).toHaveCount(6);
  await expect(b.page.locator('.msg .text')).toHaveCount(6);
  await a.page.setViewportSize({ width: 1000, height: 420 }); // short, so the list scrolls
  await a.page.evaluate(() => {
    const inner = document.querySelector('.vl-inner')!;
    const day = inner.querySelector('.vl-day')!;
    for (let i = 0; i < 3; i++) {
      const c = day.cloneNode(true) as HTMLElement;
      c.querySelector('.date span')!.textContent = `${3 + i} December`;
      inner.insertBefore(c, day);
    }
  });
  const list = a.page.locator('.vl');
  await expect.poll(() => list.evaluate((e) => e.scrollHeight > e.clientHeight + 200)).toBe(true);
  await expect(a.page.locator('.date').first()).toBeVisible();
  const hdrs = await a.page.locator('.vl-hdr').evaluateAll((els) => els.map((e) => getComputedStyle(e).position));
  expect(hdrs.length).toBeGreaterThanOrEqual(3);
  expect(hdrs.every((p) => p === 'static')).toBe(true);
  expect(await a.page.locator('.date').first().evaluate((e) => getComputedStyle(e).position)).toBe('static');
  const overlaps = () =>
    a.page.evaluate(() => {
      const root = document.querySelector('.vl')!.getBoundingClientRect();
      const r = (e: Element) => e.getBoundingClientRect();
      const bubbles = [...document.querySelectorAll('.bubble')].map(r);
      return [...document.querySelectorAll('.date span')]
        .map(r)
        .filter((p) => p.bottom > root.top && p.top < root.bottom)
        .filter((p) => bubbles.some((q) => p.left < q.right && p.right > q.left && p.top < q.bottom - 1 && p.bottom > q.top + 1)).length;
    });
  for (const top of [0, 150, 320, 10_000]) {
    await list.evaluate((e, y) => (e.scrollTop = y), top);
    await settled(a.page);
    expect(await overlaps()).toBe(0);
  }
  await list.evaluate((e) => (e.scrollTop = 150));
  await snap(a.page, 'after-date-separator');
});

test('dialogs are a floating card over a dimmed backdrop; a backdrop click closes without side effects', async ({ browser, stack }, info) => {
  const phone = info.project.name.startsWith('mobile');
  const { a } = await pair(browser, stack);
  // touch: a tap on the bubble opens the menu; mouse: right click
  const openMenu = (loc: import('@playwright/test').Locator) => (phone ? loc.tap() : loc.click({ button: 'right' }));
  await send(a, 'keep me');
  const bubble = a.page.locator('.msg', { has: a.page.getByText('keep me', { exact: true }) }).locator('.bubble');
  await openMenu(bubble);
  await a.page.getByRole('menuitem', { name: 'Delete' }).click();
  const dlg = a.page.getByRole('dialog', { name: 'Delete this message?' });
  await expect(dlg).toBeVisible();
  await settled(a.page);
  await snap(a.page, 'after-dialog');
  expect(await dlg.evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/^rgba\(0, 0, 0, 0\.\d+\)$/);
  const card = dlg.locator('.dlg-card');
  const box = (await card.boundingBox())!;
  const vp = a.page.viewportSize()!;
  expect(box.width).toBeLessThanOrEqual(400);
  if (!phone) expect(box.width).toBeLessThan(vp.width - 40);
  expect(box.height).toBeLessThan(vp.height - 40);
  expect(box.x).toBeGreaterThanOrEqual(8); // side margins on a phone too: a card, not a full-screen layer
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width - 8);
  // a click inside the card (not on a button) keeps it open
  await card.locator('h3').click();
  await expect(dlg).toBeVisible();
  // the backdrop closes it exactly like Cancel: nothing deleted, focus back on the bubble
  await a.page.mouse.click(8, 8);
  await expect(dlg).toHaveCount(0);
  await expect(bubble).toBeVisible();
  await expect(a.page.locator('.msg .text', { hasText: 'keep me' })).toHaveCount(1);
  // Escape still works
  await openMenu(bubble);
  await a.page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(dlg).toBeVisible();
  await a.page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
});

test('wide layout: a click on the chat closes the side panel (and only that); an edited name is kept', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  const { a } = await pair(browser, stack);
  await send(a, 'some text');
  await openSettingsFromMenu(a.page);
  await expect(a.page).toHaveURL(/\/settings$/);
  const panel = a.page.locator('.screen');
  await expect(panel).toBeVisible();
  await settled(a.page);
  await snap(a.page, 'panel-open');
  const name = a.page.getByLabel('Your name').or(a.page.locator('input[aria-label="Name"], input.input').first()).first();
  await name.fill('Alicia Edited');
  const composer = a.page.getByRole('textbox', { name: 'Message' });
  const attach = a.page.locator('.attach-btn');
  const at = (await attach.boundingBox())!;
  await a.page.mouse.click(at.x + at.width / 2, at.y + at.height / 2); // a plain click on the chat beside the panel: closes it, activates nothing
  await expect(a.page).not.toHaveURL(/\/settings$/);
  await expect(panel).toHaveCount(0);
  await expect(a.page.getByRole('menu')).toHaveCount(0);
  await expect(composer).toBeVisible();
  await expect(attach).toHaveAttribute('aria-expanded', 'false');
  // the edited name was saved on the way out
  await openSettingsFromMenu(a.page);
  await expect(a.page.locator('.screen input.input').first()).toHaveValue('Alicia Edited');
  // opening a panel from the chat does not close it at once
  await a.page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await a.page.locator('.who').click();
  await expect(a.page.getByRole('heading', { name: /info|Group|Contact/i }).first()).toBeVisible();
  await a.page.waitForTimeout(600);
  await expect(a.page.locator('.screen')).toBeVisible();
});

test('phone width: a click on the screen or on the chat behind it does not close a full-screen panel', async ({ browser, stack }, info) => {
  test.skip(!info.project.name.startsWith('mobile'), 'phone widths only; the wide side-panel behaviour is the test above');
  const { a } = await pair(browser, stack);
  await a.page.getByRole('button', { name: 'Back' }).first().tap().catch(() => undefined); // chat -> list (phone shows one pane)
  await openSettingsFromMenu(a.page);
  await expect(a.page).toHaveURL(/\/settings$/);
  const panel = a.page.locator('.screen');
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((e) => Math.round(e.getBoundingClientRect().width) >= innerWidth - 1)).toBe(true);
  await panel.locator('.screen-scroll').tap({ position: { x: 4, y: 4 } });
  await a.page.evaluate(() => (document.querySelector('.main') as HTMLElement).click()); // a click that lands on the chat behind the panel
  await a.page.waitForTimeout(400);
  await expect(a.page).toHaveURL(/\/settings$/);
  await expect(panel).toBeVisible();
});
