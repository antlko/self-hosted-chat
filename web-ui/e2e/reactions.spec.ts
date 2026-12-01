import { expect, pair, send, test, type User } from './fixtures';

const msgOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${text}$`) }) });

test('reactions: A reacts through the hover heart + picker, B sees the chip live and answers from the menu row, A switches and removes', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'react to me');
  await expect(msgOf(b, 'react to me')).toBeVisible();
  await expect(msgOf(a, 'react to me').locator('.bubble.can-act')).toHaveCount(1, { timeout: 30_000 }); // sequenced

  // desktop: the heart is invisible until the row is hovered, then fades in; hovering it opens the picker
  const heart = msgOf(a, 'react to me').locator('.rx-heart');
  await expect(heart).toHaveCSS('opacity', '0');
  await msgOf(a, 'react to me').locator('.bubble').hover();
  await expect(heart).toHaveCSS('opacity', '1');
  await heart.hover();
  await a.page.getByRole('button', { name: 'React with 👍' }).click();
  await expect(msgOf(a, 'react to me').locator('.rx-chip.mine')).toContainText('👍');
  await expect(msgOf(b, 'react to me').locator('.rx-chip')).toHaveCount(1);
  await expect(msgOf(b, 'react to me').locator('.rx-chip')).toContainText('👍');
  await expect(msgOf(b, 'react to me').locator('.rx-chip.mine')).toHaveCount(0);

  // B answers with another emoji from the menu row: two chips on both sides
  await expect(msgOf(b, 'react to me').locator('.bubble.can-act')).toHaveCount(1);
  await msgOf(b, 'react to me').locator('.bubble').click({ button: 'right' });
  await b.page.getByRole('menuitemcheckbox', { name: 'React with 🔥' }).click();
  for (const u of [a, b]) await expect(msgOf(u, 'react to me').locator('.rx-chip')).toHaveCount(2);
  await expect(msgOf(b, 'react to me').locator('.rx-chip.mine')).toContainText('🔥');

  // A switches (one reaction per person) and then removes by clicking the chip
  await msgOf(a, 'react to me').locator('.bubble').hover();
  await msgOf(a, 'react to me').locator('.rx-heart').click(); // plain click: heart
  await expect(msgOf(a, 'react to me').locator('.rx-chip.mine')).toContainText('❤️');
  await expect(msgOf(b, 'react to me').locator('.rx-chip', { hasText: '❤️' })).toHaveCount(1);
  await expect(msgOf(b, 'react to me').locator('.rx-chip', { hasText: '👍' })).toHaveCount(0);
  await msgOf(a, 'react to me').locator('.rx-chip.mine').click();
  await expect(msgOf(a, 'react to me').locator('.rx-chip.mine')).toHaveCount(0);
  await expect(msgOf(b, 'react to me').locator('.rx-chip')).toHaveCount(1);
  await expect(msgOf(b, 'react to me').locator('.rx-chip')).toContainText('🔥');
});
