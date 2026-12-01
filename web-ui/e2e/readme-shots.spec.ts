import { bubbles, createInvite, expect, joinViaLink, newUser, openSettingsFromMenu, pair, send, settled, shot, test } from './fixtures';

/**
 * Regenerates the screenshots used by README.md (docs/screenshots). Not part of the normal run:
 *   E2E_README_SHOTS=1 npx playwright test e2e/readme-shots.spec.ts --project=chromium
 * Phone-sized, 2x, English.
 */
test.skip(!process.env.E2E_README_SHOTS, 'only when regenerating the README screenshots');

const PHONE = { viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } as const;
const OUT = '../docs/screenshots';

test('README screenshots', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', PHONE);
  const snap = async (name: string) => {
    await settled(a.page);
    await a.page.evaluate(() => document.querySelectorAll('.screen-scroll, .screen-body, .screen').forEach((el) => (el.scrollLeft = 0))); // a click can nudge a wide child sideways
    // list rows slide into place when the order changes: wait until no row moves between two frames
    await a.page.waitForFunction(
      () =>
        new Promise<boolean>((resolve) => {
          const ys = () => [...document.querySelectorAll('.row')].map((r) => Math.round(r.getBoundingClientRect().top)).join();
          const first = ys();
          setTimeout(() => resolve(first === ys()), 400);
        }),
      undefined,
      { timeout: 10_000, polling: 500 },
    );
    await shot(a.page, `${OUT}/${name}.png`);
  };

  // a group with Carol and a second direct chat with Dave, so the list has something in it
  await a.page.getByRole('button', { name: 'Back' }).click();
  const groupLink = await createInvite(a, 'group', 'Family');
  const c = await newUser(browser, stack, 'Carol', PHONE);
  await joinViaLink(c, groupLink);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(c, 'Who is bringing the cake? 🎂');
  await expect(bubbles(a).last()).toHaveText('Who is bringing the cake? 🎂');
  await send(a, 'Me! See you at 7.');

  await a.page.getByRole('button', { name: 'Back' }).click();
  const dlink = await createInvite(a, 'direct');
  const d = await newUser(browser, stack, 'Dave', PHONE);
  await joinViaLink(d, dlink);
  await expect(d.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await send(d, 'Thanks for the invite, it works');
  await expect(bubbles(a).last()).toHaveText('Thanks for the invite, it works');

  // the direct chat with Bob: a short, believable conversation (b's page still shows the chat)
  await a.page.goto('/');
  await a.page.locator('.row', { hasText: 'Bob' }).first().click();
  await send(b, 'Morning! Is the server back up?');
  await expect(bubbles(a).last()).toHaveText('Morning! Is the server back up?');
  await send(a, 'Yes, I redeployed it an hour ago. Everything is end-to-end encrypted, so even I cannot read your messages 🙂');
  await expect(bubbles(b).last()).toContainText('end-to-end encrypted');
  await send(a, 'Hey Bob, did the new build install on your phone?');
  await expect(bubbles(b).last()).toHaveText('Hey Bob, did the new build install on your phone?');
  await send(b, 'Yes, it updated by itself, I did not tap anything');
  await expect(bubbles(a).last()).toHaveText('Yes, it updated by itself, I did not tap anything');
  await send(a, 'Nice. Calling you in a minute 📞');
  await expect(bubbles(b).last()).toHaveText('Nice. Calling you in a minute 📞');
  await send(b, 'Sure 👍');
  await expect(bubbles(a).last()).toHaveText('Sure 👍');
  await expect(a.page.locator('.tick-read').first()).toBeVisible();
  await snap('chat-light');

  await a.page.emulateMedia({ colorScheme: 'dark' });
  await snap('chat-dark');
  await a.page.emulateMedia({ colorScheme: 'light' });

  // list: leave a few unread messages from Carol and Dave
  await a.page.getByRole('button', { name: 'Back' }).click();
  await send(c, 'Bring the candles too');
  await send(d, 'See you tomorrow');
  await expect(a.page.locator('.row', { hasText: 'Family' }).first()).toBeVisible();
  await snap('chat-list');

  // group info
  await a.page.locator('.row', { hasText: 'Family' }).first().click();
  await a.page.locator('.who').click();
  await snap('group-info');

  // settings
  await a.page.goto('/settings');
  await expect(a.page.locator('.screen .settings')).toBeVisible();
  // the recovery code, shown once
  await a.page.getByRole('button', { name: 'Create code' }).click();
  await expect(a.page.getByText('Anyone with this code can take over your account.')).toBeVisible({ timeout: 30_000 });
  await expect(a.page.locator('.rec-group')).toHaveCount(8);
  await snap('recovery');
  await a.page.reload();
  await a.page.goto('/settings');
  await expect(a.page.locator('.screen .settings')).toBeVisible();

  // lock screen: set a PIN, lock now
  const tap = async (digits: string) => {
    for (const dgt of digits) await a.page.locator('.pinpad').getByRole('button', { name: dgt, exact: true }).click();
  };
  await a.page.locator('.screen').getByRole('button', { name: 'Set PIN' }).click();
  await tap('482915');
  await expect(a.page.getByText('Enter the PIN again')).toBeVisible();
  await tap('482915');
  await a.page.getByRole('button', { name: 'Lock now' }).click();
  await expect(a.page.getByText('Enter your PIN')).toBeVisible();
  await expect(a.page.locator('.pinpad[data-ready]')).toBeVisible();
  await snap('pin');
  void openSettingsFromMenu;
});
