/**
 * Direct transfer through a RELAY: real server + real coturn (calls.globalSetup.ts). "Through the server only" is chosen on both
 * sides (calls.fallback = 0, relay-only), so the only possible path is the TURN relay: this is the path a phone behind a strict NAT
 * (or Cloudflare TURN) takes. The bytes must arrive intact and the card must say "via relay".
 * Run: npx playwright test -c playwright.calls.config.ts e2e/transfer.calls.spec.ts --project=chromium --project=webkit
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { closeContexts, createInvite, expect, joinViaLink, newUser, setupAdmin, test } from './fixtures';
import { startCallStack } from './calls.stack';

test('relay-only: the file goes through the TURN relay, intact, and the card says so', async ({ browser }) => {
  test.setTimeout(180_000);
  const stack = await startCallStack('udp');
  try {
    const a = await newUser(browser, stack, 'Alice');
    const b = await newUser(browser, stack, 'Bob');
    for (const u of [a, b]) await u.ctx.addInitScript(() => localStorage.setItem('calls.fallback', '0'));
    await setupAdmin(a, stack);
    await joinViaLink(b, await createInvite(a));
    await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    for (const u of [a, b]) await u.page.evaluate(() => delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker);

    const data = randomBytes(40 * 1024 * 1024 + 5);
    await a.page.getByRole('button', { name: 'Attach' }).click();
    const chooser = a.page.waitForEvent('filechooser');
    await a.page.getByRole('menuitem', { name: 'Direct transfer' }).click();
    await (await chooser).setFiles([{ name: 'relayed.bin', mimeType: 'application/octet-stream', buffer: data }]);
    const card = b.page.locator('.xf').last();
    const dl = b.page.waitForEvent('download', { timeout: 120_000 });
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(card).toContainText('via relay', { timeout: 60_000 });
    const d = await dl;
    const got = readFileSync(await d.path());
    expect(got.length).toBe(data.length);
    expect(createHash('sha256').update(got).digest('hex')).toBe(createHash('sha256').update(data).digest('hex'));
    await expect(card).toContainText('Saved', { timeout: 60_000 });
  } finally {
    await closeContexts();
    await stack.stop();
  }
});
