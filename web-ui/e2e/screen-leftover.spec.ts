import { expect, joinViaLink, createInvite, newUser, setupAdmin, test, type User } from './fixtures';

/** After New chat / the invite screen hands over to a chat, no `.screen` may stay mounted behind it (Esc in the chat would goBack). */
for (const motion of ['no-preference', 'reduce'] as const) {
  test(`no screen is left behind an open chat after New chat and invite (${motion} motion)`, async ({ browser, stack }) => {
    const a = await newUser(browser, stack, 'Alice');
    await a.page.emulateMedia({ reducedMotion: motion });
    await setupAdmin(a, stack);
    const screens = a.page.locator('.screen');
    await expect(screens).toHaveCount(0);

    // group: New chat -> invite -> Done
    await createInvite(a, 'group', 'Family');
    await expect(screens).toHaveCount(1);
    await a.page.getByRole('button', { name: 'Done' }).click();
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(screens).toHaveCount(0);

    // group: invite -> Back (same destination)
    await createInvite(a, 'group', 'Second');
    await a.page.getByRole('button', { name: 'Back' }).last().click();
    await expect(screens).toHaveCount(0);

    // direct: the partner joins -> the invite screen hands over to the chat
    const link = await createInvite(a, 'direct');
    const b: User = await newUser(browser, stack, 'Bob');
    await joinViaLink(b, link);
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(screens).toHaveCount(0);
    const url = a.page.url();
    await a.page.keyboard.press('Escape');
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    expect(a.page.url()).toBe(url);
  });
}
