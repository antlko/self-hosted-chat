import { bubbles, expect, newUser, pair, send, test } from './fixtures';

test('2. A sends while B is offline: one check; B gets them in order; two grey, then two accent when B opens the chat', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'warmup');
  await expect(b.page.locator('.msg .text')).toHaveText(['warmup']);
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', 'read');
  // B goes away (page closed; its storage stays in the context)
  await b.page.close();
  await send(a, 'one');
  await send(a, 'two');
  await send(a, 'three');
  const own = a.page.locator('.msg.out .tick');
  await expect(own.nth(1)).toHaveAttribute('data-status', 'sent');
  await expect(own.nth(2)).toHaveAttribute('data-status', 'sent');
  await expect(own.nth(3)).toHaveAttribute('data-status', 'sent');
  // B comes back on the chat list: messages arrive (unread badge), the chat is not open yet
  b.page = await b.ctx.newPage();
  await b.page.goto('/');
  await expect(b.page.locator('.row .badge')).toHaveText('3');
  await expect(own.nth(3)).toHaveAttribute('data-status', 'delivered');
  await expect(own.nth(1)).toHaveAttribute('data-status', 'delivered');
  // B opens the chat: in order, and A sees accent ticks
  await b.page.locator('.row').first().click();
  await expect(bubbles(b)).toHaveText(['warmup', 'one', 'two', 'three']);
  await expect(own.nth(3)).toHaveAttribute('data-status', 'read');
  await expect(own.nth(1)).toHaveAttribute('data-status', 'read');
  void newUser;
});

test('2b. context.setOffline: B receives after going back online', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await b.ctx.setOffline(true);
  b.net.off(); // WebKit keeps an already open WebSocket alive under setOffline: B would receive and read while "offline"
  await send(a, 'while-offline');
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', 'sent');
  await b.ctx.setOffline(false);
  b.net.on();
  await b.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(bubbles(b)).toHaveText(['while-offline'], { timeout: 40_000 });
});
