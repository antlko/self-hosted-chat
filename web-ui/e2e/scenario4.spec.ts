import { expect, frames, pair, send, test } from './fixtures';

test('4. B offline across 1200 messages: catch-up, newest at bottom, scrolling up paginates to the first', async ({ browser, stack }, info) => {
  test.setTimeout(300_000);
  test.skip(info.project.name.startsWith('mobile'), 'desktop projects only');
  const { a, b } = await pair(browser, stack);
  await send(a, 'start');
  await expect(b.page.locator('.msg .text')).toHaveText(['start']);
  await b.page.close();
  // type through the real composer (input + Enter key events) from inside the page: 1200 round-trips through Playwright are too slow on WebKit
  await a.page.evaluate(async () => {
    const ta = document.querySelector('textarea')!;
    for (let i = 1; i <= 1200; i++) {
      ta.value = `m${i}`;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      if (i % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  });
  await expect(a.page.locator('.msg.out .tick[data-status="pending"]')).toHaveCount(0, { timeout: 120_000 });
  b.page = await b.ctx.newPage();
  await b.page.goto('/');
  await expect(b.page.locator('.row .badge')).toHaveText('99+', { timeout: 120_000 });
  await expect(b.page.locator('.row-preview')).toHaveText('m1200', { timeout: 120_000 });
  await b.page.locator('.row').first().click();
  const list = b.page.locator('.vl');
  // opens at the first unread, with a jump-to-latest button carrying the unread count
  await expect(b.page.locator('.unread-div')).toBeVisible();
  await b.page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(b.page.locator('.msg .text', { hasText: /^m1200$/ })).toBeVisible({ timeout: 45_000 });
  await expect(b.page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
  // scroll to the top repeatedly until the very first message appears (older pages load on demand)
  for (let i = 0; i < 200; i++) {
    if (await b.page.locator('.msg .text', { hasText: /^start$/ }).count()) break;
    await list.evaluate((el) => (el.scrollTop = 0));
    await frames(b.page);
  }
  await expect(b.page.locator('.msg .text', { hasText: /^start$/ })).toBeVisible();
  // virtualized: far fewer rows in the DOM than messages
  expect(await b.page.locator('.vl-row').count()).toBeLessThan(200);
  // ticks on A: all read once B opened the chat
  await expect(a.page.locator('.msg.out .tick[data-status="read"]').last()).toBeVisible({ timeout: 30_000 });
});
