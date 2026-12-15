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
const variations = (u: User) => u.page.getByRole('radiogroup', { name: 'Variations' });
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
  await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', 'pf-autumn-1');
  await expect(a.page.getByTestId('pb-preview').locator('.ph-info[data-has-bg="1"][data-bg="pf-autumn-1"]')).toHaveCount(1);
  await expect(variations(a).getByRole('radio')).toHaveCount(3);
  await expect(variations(a).getByRole('radio', { name: 'Variation 1' })).toBeChecked();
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
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-autumn-1', { timeout: 20_000 });
  await expect(banner(b).locator('.ph-art canvas.ph-cv')).toHaveCount(1);

  // reload B (it reopens on the profile screen): stored (sealed) per contact
  await b.page.reload();
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-autumn-1', { timeout: 20_000 });

  // another season replaces it (a variation chosen before the season change is kept), then a variation of it
  await variations(a).getByRole('radio', { name: 'Variation 2' }).click();
  await seasons(a).getByRole('radio', { name: 'Winter' }).click();
  await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', 'pf-winter-2');
  await save(a);
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-winter-2', { timeout: 20_000 });
  await expect(banner(b).locator('.ph-sky[data-s="winter-2"]')).toHaveCount(1);
  await variations(a).getByRole('radio', { name: 'Variation 3' }).click();
  await save(a);
  await expect(banner(b)).toHaveAttribute('data-bg', 'pf-winter-3', { timeout: 20_000 });

  // sharing off: the banner disappears at B; A keeps the choice across a reload
  await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
  await save(a);
  await expect(banner(b)).toHaveCount(0, { timeout: 20_000 });
  await a.page.reload();
  await expect(a.page.getByTestId('pb-preview')).toBeVisible();
  await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', 'pf-winter-3');
  await expect(a.page.getByRole('switch', { name: 'Show my background to my contacts' })).not.toBeChecked();
});

/** Feedback 2026-12-15: the chat-list header is square and fades into the list; the drawer has an "Edit background" button (also with no background set). */
test('profile background: chat-list header is square and fades out; the drawer button opens the picker, with or without a background', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await a.page.setViewportSize({ width: 375, height: 740 });
  await a.page.goto('/');
  const drawerBtn = a.page.getByRole('button', { name: 'Edit background' });
  // no background yet: the button is there and offers to add one; the header has no hero
  await a.page.getByRole('button', { name: 'Open menu' }).click();
  await expect(drawerBtn).toBeVisible();
  await expect(a.page.locator('.drawer .ph[data-has-bg="1"]')).toHaveCount(0);
  await drawerBtn.click();
  await expect(a.page.getByTestId('pb-preview')).toBeVisible();
  await expect(a.page).toHaveURL(/\/settings\/profile-background$/);
  await seasons(a).getByRole('radio', { name: 'Summer' }).click();
  await variations(a).getByRole('radio', { name: 'Variation 3' }).click();
  await save(a);
  await a.page.goto('/');
  const hero = a.page.locator('.chatlist .ph-list[data-has-bg="1"]');
  await expect(hero).toHaveAttribute('data-bg', 'pf-summer-3');
  expect(await hero.evaluate((e) => getComputedStyle(e).borderRadius)).toMatch(/^0(px)?$/);
  // the fade is on the sky (the art box is taller than the header: the snow goes on below it, the canvas erases its own overhang)
  const mask = await hero.locator('.ph-sky').evaluate((e) => getComputedStyle(e, '::before').maskImage || getComputedStyle(e, '::before').webkitMaskImage);
  expect(mask).toContain('linear-gradient');
  await a.page.getByRole('button', { name: 'Open menu' }).click();
  await expect(a.page.locator('.drawer .ph-drawer[data-has-bg="1"]')).toHaveAttribute('data-bg', 'pf-summer-3');
  // the pencil sits in the corner: it overlaps neither the avatar button nor the name
  const box = async (sel: string) => a.page.locator(sel).first().boundingBox();
  const [e, av, nm] = [await box('.drawer-editbg'), await box('.drawer .photo-btn'), await box('.drawer-name')];
  const hit = (p: NonNullable<typeof e>, q: NonNullable<typeof e>) => p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
  expect(e && av && nm).toBeTruthy();
  expect(hit(e!, av!)).toBe(false);
  expect(hit(e!, nm!)).toBe(false);
  await a.page.getByRole('button', { name: 'Edit background' }).click();
  await expect(variations(a).getByRole('radio', { name: 'Variation 3' })).toBeChecked();
});

/** All twelve ids are choosable and shown in the list header and the preview, in both theme kinds (24 looks); screenshots with E2E_SHOTS. */
test('profile background: all 12 season ids render in the list header, light and dark', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a } = await pair(browser, stack);
  await a.page.setViewportSize({ width: 1280, height: 800 });
  await openOwn(a);
  for (const season of ['Autumn', 'Winter', 'Spring', 'Summer'] as const) {
    await seasons(a).getByRole('radio', { name: season }).click();
    for (const n of [1, 2, 3]) {
      await variations(a).getByRole('radio', { name: `Variation ${n}` }).click();
      const id = `pf-${season.toLowerCase()}-${n}`;
      await expect(a.page.getByTestId('pb-preview-art')).toHaveAttribute('data-bg', id);
      await save(a);
      await expect(a.page.locator('.chatlist .ph-list[data-has-bg="1"]')).toHaveAttribute('data-bg', id);
      for (const scheme of ['light', 'dark'] as const) {
        await a.page.emulateMedia({ colorScheme: scheme });
        await a.page.getByTestId('pb-preview').scrollIntoViewIfNeeded();
        await snap(a.page, `look-${id}-${scheme}`);
        // the drawer shows the same background (its own copy of the hero)
        await a.page.getByRole('button', { name: 'Open menu' }).click();
        await expect(a.page.locator('.drawer .ph-drawer[data-has-bg="1"]')).toHaveAttribute('data-bg', id);
        await snap(a.page, `drawer-${id}-${scheme}`);
        await a.page.keyboard.press('Escape');
        await expect(a.page.locator('.drawer')).toHaveCount(0);
      }
    }
  }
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
    await variations(a).getByRole('radio', { name: 'Variation 2' }).click();
    await save(a);
    await a.page.getByTestId('pb-preview').scrollIntoViewIfNeeded();
    await snap(a.page, `a-picker-${scheme}-${width}`);
    await seasons(a).getByRole('radio', { name: 'Summer' }).scrollIntoViewIfNeeded();
    await openProfile(b);
    await expect(banner(b)).toHaveAttribute('data-bg', 'pf-winter-2', { timeout: 20_000 });
    await snap(b.page, `b-sees-${scheme}-${width}`);
    // the member (safety) screen shows it too
    await b.page.locator('.screen:not(.leaving) .member-main').first().click();
    await expect(b.page.locator('.screen:not(.leaving) .safety .ph[data-has-bg="1"]')).toHaveAttribute('data-bg', 'pf-winter-2');
    await snap(b.page, `b-member-${scheme}-${width}`);
  });
}
