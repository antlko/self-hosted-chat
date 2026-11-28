import { bubbles, expect, pair, send, test } from './fixtures';

test('3. A offline queues 5 messages, reloads, outbox persists; back online: no duplicates, order kept', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  const net = a.net;
  await send(a, 'first');
  await expect(b.page.locator('.msg .text')).toHaveText(['first']);
  net.off();
  await expect(a.page.locator('.netbar:not(.update-bar)')).toBeVisible({ timeout: 20_000 });
  const msgs = ['q1', 'q2', 'q3', 'q4', 'q5'];
  for (const m of msgs) await send(a, m);
  await expect(a.page.locator('.msg.out .tick[data-status="pending"]')).toHaveCount(5);
  await a.page.reload();
  // outbox survived the reload (still offline)
  await expect(bubbles(a)).toHaveText(['first', ...msgs]);
  await expect(a.page.locator('.msg.out .tick[data-status="pending"]')).toHaveCount(5);
  net.on();
  await expect(bubbles(b)).toHaveText(['first', ...msgs], { timeout: 60_000 });
  await expect(bubbles(a)).toHaveText(['first', ...msgs]);
  await expect(a.page.locator('.msg.out .tick[data-status="pending"]')).toHaveCount(0);
  const n = stack.sql(`select count(*) from messages m join devices d on d.id = m.sender_device_id`);
  expect(Number(n)).toBeGreaterThanOrEqual(6);
});
