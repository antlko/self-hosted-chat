import type { CDPSession, Page } from '@playwright/test';
import { expect, newUser, openSettingsFromMenu, setupAdmin, test } from './fixtures';
import type { Stack } from './stack';

/** Chromium only: a CDP virtual authenticator (CTAP2, internal, resident key, user verification, PRF). */
const tap = async (p: Page, digits: string) => {
  for (const d of digits) await p.locator('.pinpad').getByRole('button', { name: d, exact: true }).click();
};

async function addAuthenticator(cdp: CDPSession): Promise<string> {
  await cdp.send('WebAuthn.enable');
  const r = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  } as never);
  return (r as { authenticatorId: string }).authenticatorId;
}

test('passkey: add in Settings, unlock with it after a reload, PIN stays the fallback when the authenticator is gone', async ({ browser, stack }, info) => {
  test.skip(info.project.name !== 'chromium', 'CDP virtual authenticator');
  test.setTimeout(120_000);
  // WebAuthn refuses IP literals as the relying party: reach the same server as `localhost`
  const local = { ...stack, url: stack.url.replace('127.0.0.1', 'localhost') } as Stack;
  const a = await newUser(browser, local, 'Alice');
  await setupAdmin(a, local);
  const p = a.page;
  const cdp = await a.ctx.newCDPSession(p);
  const authId = await addAuthenticator(cdp);

  await openSettingsFromMenu(p);
  await p.locator('.screen').getByRole('button', { name: 'Set PIN' }).click();
  await tap(p, '482915');
  await expect(p.getByText('Enter the PIN again')).toBeVisible();
  await tap(p, '482915');
  await expect(p.getByRole('button', { name: 'Lock now' })).toBeVisible();

  const row = p.locator('.screen').getByRole('button', { name: /^Passkey/ });
  await expect(row).toBeEnabled();
  await row.click();
  await tap(p, '482915');
  await p.getByRole('button', { name: 'Create passkey' }).click();
  await expect(row).toContainText('On');
  const creds = await cdp.send('WebAuthn.getCredentials', { authenticatorId: authId });
  expect(creds.credentials).toHaveLength(1);

  // reload: the lock screen offers the passkey and the virtual authenticator answers it
  await p.reload();
  await expect(p.getByRole('button', { name: 'New chat' }).first()).toBeVisible({ timeout: 30_000 }); // no PIN typed
  await expect(p.getByText('Enter your PIN')).toHaveCount(0);
  const used = await cdp.send('WebAuthn.getCredentials', { authenticatorId: authId });
  expect(used.credentials[0]!.signCount).toBeGreaterThan(0); // the authenticator really answered

  // the authenticator is gone: the button stays, the PIN still opens the app
  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: authId });
  await p.reload();
  await expect(p.getByText('Enter your PIN')).toBeVisible();
  await expect(p.getByRole('button', { name: 'Unlock with passkey' })).toBeVisible();
  await tap(p, '482915');
  await expect(p.getByText('Enter your PIN')).toHaveCount(0, { timeout: 30_000 });
});
