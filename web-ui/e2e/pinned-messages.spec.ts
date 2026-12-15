import { createInvite, expect, joinViaLink, newUser, pair, send, setupAdmin, test, type User } from './fixtures';

/** ADR-013: shared pinned messages: the menu item, the service line, the bar above the list, jump to a target outside the loaded window, unpin. */
const msgOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${text}$`) }) });
const lines = (u: User) => u.page.locator('.msglist .pinline-line');
const bar = (u: User) => u.page.getByTestId('pin-bar');

async function chooseFromMenu(u: User, text: string, item: string): Promise<void> {
  await msgOf(u, text).locator('.bubble').click({ button: 'right' });
  await expect(u.page.getByRole('menu', { name: 'Message actions' })).toBeVisible();
  await u.page.getByRole('menuitem', { name: item }).click();
}

test('direct: A pins -> service line and bar on both sides; tap scrolls to a target outside the loaded window and flashes it; several pins; unpin removes the bar', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'pin-target');
  await expect(msgOf(b, 'pin-target')).toBeVisible({ timeout: 20_000 });
  await chooseFromMenu(a, 'pin-target', 'Pin');
  await expect(lines(a)).toHaveText(['You pinned "pin-target"'], { timeout: 20_000 });
  await expect(lines(b)).toHaveText(['Alice pinned "pin-target"'], { timeout: 20_000 });
  // the pinned bubble itself carries a small pin icon next to its time, on both sides
  await expect(msgOf(a, 'pin-target').getByTestId('pin-mark')).toHaveCount(1);
  await expect(msgOf(b, 'pin-target').getByTestId('pin-mark')).toHaveCount(1);
  await expect(bar(a)).toContainText('pin-target');
  await expect(bar(b)).toContainText('pin-target');
  await expect(bar(b)).toContainText('Pinned message');
  // the menu now offers Unpin for it, not Pin
  await msgOf(b, 'pin-target').locator('.bubble').click({ button: 'right' });
  await expect(b.page.getByRole('menuitem', { name: 'Unpin' })).toBeVisible();
  await expect(b.page.getByRole('menuitem', { name: 'Pin', exact: true })).toHaveCount(0);
  await b.page.keyboard.press('Escape');

  // push the target far above B's loaded window
  for (let i = 1; i <= 100; i++) await send(a, `filler ${i}`);
  await expect(msgOf(b, 'filler 100')).toBeVisible({ timeout: 60_000 });
  await b.page.reload();
  await expect(msgOf(b, 'filler 100')).toBeVisible({ timeout: 30_000 });
  await expect(bar(b)).toContainText('pin-target', { timeout: 20_000 });
  await expect(msgOf(b, 'pin-target')).toHaveCount(0);

  await bar(b).getByRole('button', { name: /Pinned message/ }).first().click();
  await expect(msgOf(b, 'pin-target')).toBeVisible({ timeout: 20_000 });
  await expect(msgOf(b, 'pin-target')).toHaveClass(/flash/);
  await expect(msgOf(b, 'pin-target')).not.toHaveClass(/flash/, { timeout: 6_000 }); // the highlight fades out

  // a second pin: the bar shows the newest first, "#1"; a tap jumps and moves on to the older one
  await chooseFromMenu(a, 'filler 100', 'Pin');
  await expect(bar(b)).toContainText('Pinned message #1', { timeout: 20_000 });
  await expect(bar(b)).toContainText('filler 100');
  await bar(b).getByRole('button', { name: /Pinned message #1/ }).click();
  await expect(bar(b)).toContainText('Pinned message #2');
  await expect(bar(b)).toContainText('pin-target');

  // unpin both from A's bar; the bar leaves on both sides, the service lines of the unpins draw nothing
  const countLines = await lines(b).count();
  await bar(a).getByRole('button', { name: 'Unpin' }).click();
  await bar(a).getByRole('button', { name: 'Unpin' }).click();
  await expect(bar(a)).toHaveCount(0, { timeout: 20_000 });
  await expect(bar(b)).toHaveCount(0, { timeout: 20_000 });
  expect(await lines(b).count()).toBe(countLines);
  await expect(msgOf(b, 'filler 100').getByTestId('pin-mark')).toHaveCount(0);
});

test('service line cuts a long text inside the quotes', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const long = 'Long pinned message that goes on and on and on forever';
  await send(a, long);
  await expect(msgOf(b, long)).toBeVisible({ timeout: 20_000 });
  await chooseFromMenu(a, long, 'Pin');
  await expect(lines(b)).toHaveText(['Alice pinned "Long pinned message that goes on…"'], { timeout: 20_000 });
});

test('group: any member may pin and unpin; the newcomer side shows the line and the bar', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  const link = await createInvite(a, 'group', 'Team');
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(a, 'team rule');
  await expect(msgOf(b, 'team rule')).toBeVisible({ timeout: 20_000 });
  await chooseFromMenu(a, 'team rule', 'Pin');
  await expect(lines(b)).toHaveText(['Alice pinned "team rule"'], { timeout: 20_000 });
  await expect(bar(b)).toContainText('team rule');
  await expect(msgOf(b, 'team rule').getByTestId('pin-mark')).toHaveCount(1);
  await chooseFromMenu(b, 'team rule', 'Unpin');
  await expect(msgOf(a, 'team rule').getByTestId('pin-mark')).toHaveCount(0, { timeout: 20_000 });
  await expect(msgOf(b, 'team rule').getByTestId('pin-mark')).toHaveCount(0, { timeout: 20_000 });
  await expect(bar(b)).toHaveCount(0, { timeout: 20_000 });
  await expect(bar(a)).toHaveCount(0, { timeout: 20_000 });
});

test('the bar shows the LAST pinned message, not the newest by date: pinning an older message later puts it first', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'older one');
  await send(a, 'newer one');
  await expect(msgOf(b, 'newer one')).toBeVisible({ timeout: 20_000 });
  await chooseFromMenu(a, 'newer one', 'Pin');
  await expect(bar(b)).toContainText('newer one', { timeout: 20_000 });
  await chooseFromMenu(a, 'older one', 'Pin'); // pinned last, although it is the older message
  await expect(bar(b)).toContainText('Pinned message #1', { timeout: 20_000 });
  await expect(bar(b)).toContainText('older one');
  await expect(bar(a)).toContainText('older one');
  // a tap jumps to it and the bar moves on to the previously pinned one
  await bar(b).getByRole('button', { name: /Pinned message #1/ }).click();
  await expect(bar(b)).toContainText('Pinned message #2');
  await expect(bar(b)).toContainText('newer one');
});
