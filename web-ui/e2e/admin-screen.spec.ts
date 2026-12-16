import { snap } from './chatsetup';
import { expect, newUser, setupAdmin, test } from './fixtures';

/** The server-admin screen against the real server: the overview shows live numbers, and the registration switch really changes the mode. */
for (const [name, vp, scheme] of [['desktop', { width: 1100, height: 760 }, 'light'], ['mobile', { width: 375, height: 740 }, 'dark']] as const) {
  test(`admin screen ${name}`, async ({ browser, stack }) => {
    const a = await newUser(browser, stack, 'Admin', { viewport: vp, colorScheme: scheme });
    await setupAdmin(a, stack);
    const p = a.page;
    await p.goto('/settings/admin');
    await expect(p.getByText('Online now')).toBeVisible({ timeout: 20_000 });
    await expect(p.getByText('Version', { exact: true })).toBeVisible();
    await expect(p.locator('svg.ad-spark').first()).toBeVisible();
    await snap(p, `admin-overview-${name}-${scheme}`);

    await p.getByRole('radio', { name: 'Registration' }).click();
    const open = p.getByRole('radio', { name: 'Open' });
    await open.click();
    await expect(open).toHaveAttribute('aria-checked', 'true');
    await expect(p.locator('.sseg-thumb').first()).toBeVisible();
    await snap(p, `admin-registration-${name}-${scheme}`);
    await p.reload(); // persisted by the server, not just optimistic UI
    await p.getByRole('radio', { name: 'Registration' }).click();
    await expect(p.getByRole('radio', { name: 'Open' })).toHaveAttribute('aria-checked', 'true');

    await p.getByRole('radio', { name: 'Users' }).click();
    await expect(p.locator('.ad-users .member')).toHaveCount(1);
    await snap(p, `admin-users-${name}-${scheme}`);
  });
}
