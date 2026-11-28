import { generateKeyPairSync } from 'node:crypto';
import { expect, pair, send, test } from './fixtures';

test('6. key change blocks sending until accepted', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'hello');
  await expect(b.page.locator('.msg .text')).toHaveText(['hello']);
  const net = a.net;
  // the server announces another identity key for B's device
  const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  net.off();
  stack.sql(`update devices set identity_pub = decode('${raw.toString('hex')}','hex') where id = (select id from devices order by created_at desc limit 1)`);
  net.on();
  await a.page.reload();
  const banner = a.page.getByRole('alert');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner.getByRole('button', { name: 'Accept' })).toBeVisible();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  await banner.getByRole('button', { name: 'Accept' }).click();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await send(a, 'after accept');
  await expect(a.page.locator('.msg.out .tick').last()).toHaveAttribute('data-status', /sent|delivered|read/);
});
