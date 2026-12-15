import type { Browser, Page } from '@playwright/test';
import { createInvite, expect, joinViaLink, newUser, setupAdmin, type User } from './fixtures';
import type { Stack } from './stack';

/** An admin with one direct chat per name (each joined by its own user) and optionally a group. Returns the admin; rows are found by title. */
export async function adminWithChats(browser: Browser, stack: Stack, names: string[], group?: string, opts: Parameters<Browser['newContext']>[0] = {}): Promise<User> {
  const a = await newUser(browser, stack, 'Alice', opts);
  await setupAdmin(a, stack);
  for (const n of names) {
    const link = await createInvite(a);
    const u = await newUser(browser, stack, n, opts.colorScheme ? { colorScheme: opts.colorScheme } : {});
    await joinViaLink(u, link);
    await expect(u.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await a.page.goto('/');
    await expect(row(a.page, n)).toBeVisible({ timeout: 30_000 });
  }
  if (group) {
    await createInvite(a, 'group', group);
    await a.page.goto('/');
    await expect(row(a.page, group)).toBeVisible({ timeout: 30_000 });
  }
  return a;
}

export const row = (p: Page, title: string) => p.locator('.rows a.row', { has: p.locator('.row-title', { hasText: new RegExp(`^${title}$`) }) });
export const rowTitles = (p: Page) => p.locator('.rows .row-title');

/** Pins a chat from its row menu (right click -> "Pin to top"). */
export async function pinFromMenu(p: Page, title: string): Promise<void> {
  await row(p, title).click({ button: 'right' });
  await p.getByRole('menu', { name: 'Chat actions' }).getByRole('menuitem', { name: 'Pin to top' }).click();
  await expect(row(p, title).locator('.row-pin')).toHaveCount(1);
}

/** Saves a screenshot under $SHOTS_DIR (set by the person who wants the pictures; otherwise nothing happens). */
export async function snap(p: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  const { shot } = await import('./fixtures');
  await shot(p, `${dir}/${name}.png`);
}
