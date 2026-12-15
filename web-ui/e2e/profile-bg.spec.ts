import { mkdirSync } from 'node:fs';
import { type Page } from '@playwright/test';
import { expect, openSettingsFromMenu, pair, send, settled, shot, test, type User } from './fixtures';

/** ADR-016: a profile-level background. A chooses it in Settings; with sharing on, B sees it on A's profile screen; sharing is on by default for a first choice and retracts. Screenshots: E2E_SHOTS=<dir>. */
const SHOTS = process.env.E2E_SHOTS;
const snap = async (p: Page, name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(p);
  await shot(p, `${SHOTS}/${name}.png`);
};

const banner = (u: User) => u.page.locator('.screen:not(.leaving) .ph-info[data-has-bg="1"]');
const seasons = (u: User) => u.page.getByRole('radiogroup', { name: 'Seasons' });
const msgOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${text}$`) }) });

/** B opens the profile (safety) screen of the person in the open direct chat. */
const openProfile = async (u: User): Promise<void> => {
  await u.page.locator('.chat-bar .who').click();
  await expect(u.page.getByRole('heading', { level: 3 }).first()).toBeVisible();
};
const openOwn = async (u: User): Promise<void> => {
  if ((u.page.viewportSize()?.width ?? 1280) < 700) await u.page.goto(new URL(u.page.url()).origin + '/'); // a phone shows the open chat only: back to the list
  await openSettingsFromMenu(u.page);
  await u.page.getByRole('button', { name: /My profile background/ }).click();
  await expect(u.page.getByTestId('pb-preview')).toBeVisible();
};
const save = async (u: User): Promise<void> => {
  await u.page.getByTestId('pb-save').click();
  await expect(u.page.getByTestId('pb-save')).toBeDisabled();
};

/** Back out of every open screen (Settings, the picker, a profile screen). */
const leave = async (u: User): Promise<void> => {
  const body = u.page.locator('.screen:not(.leaving) .screen-body');
  for (let n = await body.count(); n > 0; n = await body.count()) {
    await body.getByRole('button', { name: 'Back', exact: true }).first().click();
    await expect(u.page.locator('.screen.leaving')).toHaveCount(0); // the route changed and the old screen finished leaving
    expect(n).toBeLessThan(6);
  }
};
const openChat = (u: User, title: string) => u.page.locator('.rows a.row', { has: u.page.locator('.row-title', { hasText: new RegExp(`^${title}$`) }) }).click();

test("profile background: a first choice is shared by default, turning sharing off sends nothing, it shows on the contact's profile screen, retracts, persists", async ({ browser, stack }) => {
  test.setTimeout(170_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'Hello Bob');
  await send(b, 'Hello Alice');
  await expect(msgOf(b, 'Hello Bob')).toBeVisible();
  await expect(msgOf(a, 'Hello Alice')).toBeVisible();

  // B looks at Alice's profile: no background yet, none from the chat either
  await openProfile(b);
  await expect(banner(b)).toHaveCount(0);
  await leave(b);

  // A chooses a season; the share switch defaults ON while nothing is saved, A turns it OFF: nothing is sent
  await openOwn(a);
  await expect(a.page.getByRole('switch', { name: 'Show my background to my contacts' })).toBeChecked();
  await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
  await expect(a.page.getByRole('switch', { name: 'Show my background to my contacts' })).not.toBeChecked();
  await seasons(a).getByRole('radio', { name: 'Autumn' }).click();
  await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', 'pf-autumn');
  await expect(a.page.getByTestId('pb-preview').locator('.ph-info[data-has-bg="1"][data-bg="pf-autumn"]')).toHaveCount(1);
  await expect(a.page.getByTestId('pb-hint')).toContainText('nothing is sent');
  await save(a);
  // a later message from A reaches B after any profile item would have (same sender chain, in order): that order is the proof that nothing was sent
  await leave(a);
  await openChat(a, 'Bob');
  await send(a, 'ping 1');
  await expect(msgOf(b, 'ping 1')).toBeVisible();
  await openProfile(b);
  await expect(banner(b)).toHaveCount(0);

  // A turns sharing on and saves: B sees the banner live
  await openOwn(a);
  await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
  await expect(a.page.getByTestId('pb-hint')).toContainText('Only the name of the background is sent');
  await save(a);
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-autumn', { timeout: 20_000 });
  await expect(banner(b).locator('.ph-art canvas.ph-cv')).toHaveCount(1);

  // reload B (it reopens on the profile screen): stored (sealed) per contact
  await b.page.reload();
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-autumn', { timeout: 20_000 });

  // another season replaces it
  await seasons(a).getByRole('radio', { name: 'Winter' }).click();
  await save(a);
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-winter', { timeout: 20_000 });
  await expect(banner(b).locator('.ph-sky[data-season="winter"]')).toHaveCount(1);

  // sharing off: the banner disappears at B; A keeps the choice across a reload
  await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
  await save(a);
  await expect(banner(b)).toHaveCount(0, { timeout: 20_000 });
  await a.page.reload();
  await expect(a.page.getByTestId('pb-preview')).toBeVisible();
  await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', 'pf-winter');
  await expect(a.page.getByRole('switch', { name: 'Show my background to my contacts' })).not.toBeChecked();
});

for (const [scheme, width] of [['dark', 1280], ['light', 1280], ['dark', 375], ['light', 375]] as const) {
  test(`profile background screenshots (${scheme}, ${width}px)`, async ({ browser, stack }) => {
    test.setTimeout(120_000);
    const { a, b } = await pair(browser, stack);
    for (const u of [a, b]) {
      await u.page.emulateMedia({ colorScheme: scheme });
      await u.page.setViewportSize({ width, height: width === 375 ? 740 : 800 });
    }
    await openOwn(a);
    await seasons(a).getByRole('radio', { name: 'Winter' }).click(); // sharing is on by default
    await save(a);
    await a.page.getByTestId('pb-preview').scrollIntoViewIfNeeded();
    await snap(a.page, `a-picker-${scheme}-${width}`);
    await seasons(a).getByRole('radio', { name: 'Summer' }).scrollIntoViewIfNeeded();
    await openProfile(b);
    await expect(banner(b)).toHaveAttribute('data-bg', 'pf-winter', { timeout: 20_000 });
    await snap(b.page, `b-sees-${scheme}-${width}`);
    // the member (safety) screen shows it too
    await b.page.locator('.screen:not(.leaving) .member-main').first().click();
    await expect(b.page.locator('.screen:not(.leaving) .safety .ph[data-has-bg="1"]')).toHaveAttribute('data-bg', 'pf-winter');
    await snap(b.page, `b-member-${scheme}-${width}`);
  });
}
