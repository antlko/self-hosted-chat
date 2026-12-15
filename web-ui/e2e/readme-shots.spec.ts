import { bubbles, createInvite, expect, joinViaLink, newUser, pair, send, settled, shot, test } from './fixtures';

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

  // back to the chat with Bob: message menu, two pinned messages, shared backgrounds
  const bobRow = () => a.page.locator('.row', { hasText: 'Bob' }).first();
  const msgOf = (text: string) => a.page.locator('.msg', { has: a.page.locator('.text', { hasText: text }) });
  await a.page.goto('/');
  await bobRow().click();
  await expect(msgOf('Sure').first()).toBeVisible();
  await msgOf('Yes, it updated by itself').locator('.bubble').tap();
  await expect(a.page.getByRole('menu', { name: 'Message actions' })).toBeVisible();
  await snap('message-menu');
  await a.page.touchscreen.tap(200, 110); // outside the menu: closes it
  await expect(a.page.getByRole('menu', { name: 'Message actions' })).toHaveCount(0);

  const pinIt = async (text: string) => {
    await a.page.waitForTimeout(800); // a tap right after closing a menu is swallowed
    await msgOf(text).locator('.bubble').tap();
    await expect(a.page.getByRole('menu', { name: 'Message actions' })).toBeVisible();
    await a.page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(a.page.getByRole('menu', { name: 'Message actions' })).toHaveCount(0);
  };
  await pinIt('Yes, I redeployed it');
  await expect(a.page.getByTestId('pin-bar')).toContainText('redeployed');
  await pinIt('Calling you in a minute');
  await expect(a.page.getByTestId('pin-bar')).toContainText('Pinned message #1', { timeout: 20_000 });
  await expect(a.page.getByTestId('pin-bar')).toContainText('Calling you');
  await snap('pinned');
  await a.page.getByTestId('pin-bar').getByRole('button', { name: 'Unpin' }).click();
  await a.page.getByTestId('pin-bar').getByRole('button', { name: 'Unpin' }).click();
  await expect(a.page.getByTestId('pin-bar')).toHaveCount(0, { timeout: 20_000 });

  const openBackground = async () => {
    await a.page.locator('.chat-bar .who').click();
    await a.page.getByRole('button', { name: 'Chat background' }).click();
    await expect(a.page.getByRole('radiogroup', { name: 'Backgrounds' })).toBeVisible();
  };
  const applyBackground = async (preset: string) => {
    await openBackground();
    await a.page.getByRole('radio', { name: preset }).click();
    if (preset === 'Sunset') {
      await a.page.evaluate(() => document.querySelectorAll('*').forEach((el) => { if (el.scrollTop) el.scrollTop = 0; }));
      await snap('wallpaper-picker');
    }
    await a.page.getByRole('button', { name: 'Apply' }).click();
    await expect(a.page.getByRole('radiogroup', { name: 'Backgrounds' })).toHaveCount(0);
    await a.page.locator('.screen:not(.leaving) .screen-body').getByRole('button', { name: 'Back', exact: true }).click();
    await expect(a.page.locator('.screen-body')).toHaveCount(0);
    await expect(a.page.locator('.chat-stage > .wp')).toHaveCount(1);
  };
  await applyBackground('Sunset');
  await expect(b.page.locator('.chat-stage > .wp')).toHaveCount(1, { timeout: 20_000 });
  await send(b, 'Love the new background!');
  await expect(bubbles(a).last()).toHaveText('Love the new background!');
  await snap('wallpaper');
  await a.page.emulateMedia({ colorScheme: 'dark' });
  await applyBackground('Lavender');
  await snap('wallpaper-dark');
  await a.page.emulateMedia({ colorScheme: 'light' });
  await send(a, 'Talk to you soon 🙂'); // the last line of the chat, read: the pinned row then shows the pin icon, not a counter
  await expect(bubbles(b).last()).toHaveText('Talk to you soon 🙂');
  await expect(a.page.locator('.tick-read').last()).toBeVisible({ timeout: 20_000 });

  // chat folders, set up through Settings: two folders, one chat pinned to the top
  await a.page.goto('/settings');
  await expect(a.page.locator('.screen .settings')).toBeVisible();
  await a.page.getByText('Set up folders').click();
  const addFolder = async (name: string, chat: string) => {
    await a.page.getByRole('textbox', { name: 'New folder name' }).fill(name);
    await a.page.getByRole('button', { name: 'Add folder' }).click();
    await a.page.locator('.folder-item').last().getByRole('button', { name: /Choose chats/ }).click();
    await a.page.locator('.pick-row', { hasText: chat }).locator('input').check();
    await a.page.locator('.folder-picker').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(a.page.locator('.folder-picker')).toHaveCount(0);
  };
  await addFolder('Family', 'Family');
  await addFolder('Friends', 'Bob');
  await a.page.goto('/');
  await expect(a.page.getByRole('tab', { name: /Family/ })).toBeVisible();
  await a.page.locator('.row', { hasText: 'Bob' }).first().click({ button: 'right' });
  await a.page.getByRole('menuitem', { name: 'Pin to top' }).click();
  await expect(a.page.locator('.row', { hasText: 'Bob' }).first()).toBeVisible();
  await snap('folders');

  // side menu, opened with the real burger button
  await a.page.getByRole('button', { name: 'Open menu' }).click();
  await expect(a.page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
  await a.page.waitForTimeout(600);
  await snap('drawer');
  await a.page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Settings' }).click();

  // settings
  await expect(a.page.locator('.screen .settings')).toBeVisible();
  await a.page.waitForTimeout(600);
  await snap('settings');
  await a.page.getByText('Privacy', { exact: false }).first().scrollIntoViewIfNeeded();
  await a.page.locator('.screen-scroll, .screen-body, .screen').evaluateAll((els) => els.forEach((el) => { el.scrollTop = el.scrollHeight > el.clientHeight ? 330 : el.scrollTop; }));
  await a.page.waitForTimeout(400);
  await snap('settings-privacy');
  // the recovery code, shown once
  await a.page.getByRole('button', { name: 'Create code' }).click();
  await expect(a.page.getByText('Anyone with this code can take over your account.')).toBeVisible({ timeout: 30_000 });
  await expect(a.page.locator('.rec-group')).toHaveCount(8);
  await a.page.getByText('Your recovery code').scrollIntoViewIfNeeded();
  await a.page.getByText('Your recovery code').evaluate((el) => el.scrollIntoView({ block: 'start' }));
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
});
