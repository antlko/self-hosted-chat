import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Download } from '@playwright/test';
import { closeContexts, createInvite, expect, joinViaLink, newUser, setupAdmin, test, type User } from './fixtures';
import { startStack, type Stack } from './stack';

/**
 * Direct transfer and big (temporary) files against the real server and real browsers. The server runs with tiny limits so a few MB
 * exercise what 100 MB .. 5 GB do in production: MAX_UPLOAD_MB=1 (bigger than that is "big"), MAX_BIG_UPLOAD_MB=8, 12 MB a day.
 * The save picker is removed from the pages so the service-worker stream (the path of Firefox, Safari and phones) is what runs.
 */
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

async function pairWith(browser: import('@playwright/test').Browser, stack: Stack): Promise<{ a: User; b: User }> {
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  await joinViaLink(b, await createInvite(a));
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  for (const u of [a, b]) await u.page.evaluate(() => delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker);
  return { a, b };
}

async function pickFile(u: User, item: 'File' | 'Direct transfer', file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  await u.page.getByRole('button', { name: 'Attach' }).click();
  const chooser = u.page.waitForEvent('filechooser');
  await u.page.getByRole('menuitem', { name: item }).click();
  await (await chooser).setFiles([file]);
}

async function content(d: Download): Promise<Buffer> {
  const p = await d.path();
  return readFileSync(p);
}

test.describe('direct transfer', () => {
  test('A offers, B accepts: the bytes arrive intact, nothing touches the media store, the signalling stays tiny', async ({ browser, browserName }) => {
    // Playwright's WebKit hides host candidates behind mDNS names its sandbox cannot resolve and this stack has no reachable STUN, so two
    // WebKit contexts cannot find each other. The same data-channel path through a relay is covered in WebKit by transfer.calls.spec.ts.
    test.skip(browserName === 'webkit', 'WebKit: no resolvable ICE candidates without a relay (see transfer.calls.spec.ts)');
    test.setTimeout(150_000);
    const stack = await startStack({ env: { STUN_URLS: 'stun:127.0.0.1:9' } });
    try {
      const { a, b } = await pairWith(browser, stack);
      const data = randomBytes(6 * 1024 * 1024 + 321);
      let wsOut = 0;
      a.page.on('websocket', (ws) => ws.on('framesent', (f) => (wsOut += typeof f.payload === 'string' ? f.payload.length : f.payload.length)));
      let mediaPosts = 0;
      for (const u of [a, b]) u.page.on('request', (r) => r.url().includes('/api/media') && r.method() === 'POST' && mediaPosts++);

      await pickFile(a, 'Direct transfer', { name: 'big-direct.bin', mimeType: 'application/octet-stream', buffer: data });
      await expect(a.page.locator('.xf').last()).toContainText('Waiting for them to accept');
      const card = b.page.locator('.xf').last();
      await expect(card).toContainText('big-direct.bin');
      const dl = b.page.waitForEvent('download', { timeout: 60_000 });
      await card.getByRole('button', { name: 'Accept' }).click();
      const got = await content(await dl);
      expect(got.length).toBe(data.length);
      expect(sha(got)).toBe(sha(data));
      await expect(b.page.locator('.xf').last()).toContainText('Saved', { timeout: 60_000 });
      await expect(a.page.locator('.xf').last()).toContainText('Sent', { timeout: 60_000 });
      expect(mediaPosts).toBe(0);
      expect(stack.sql('select count(*) from media')).toBe('0');
      // the sender's socket carried only signalling (the 6 MB went over the data channel)
      expect(wsOut).toBeLessThan(40_000);
    } finally {
      await closeContexts();
      await stack.stop();
    }
  });

  test('the receiver can decline; the sender sees it', async ({ browser }) => {
    test.setTimeout(90_000);
    const stack = await startStack({ env: { STUN_URLS: 'stun:127.0.0.1:9' } });
    try {
      const { a, b } = await pairWith(browser, stack);
      await pickFile(a, 'Direct transfer', { name: 'no.bin', mimeType: 'application/octet-stream', buffer: randomBytes(1000) });
      await b.page.locator('.xf').last().getByRole('button', { name: 'Decline' }).click();
      await expect(b.page.locator('.xf').last()).toContainText('Declined');
      await expect(a.page.locator('.xf').last()).toContainText('Declined', { timeout: 20_000 });
    } finally {
      await closeContexts();
      await stack.stop();
    }
  });
});

test.describe('big files', () => {
  test('a big file shows the notice, is stored temporarily, and is saved by streaming; over the limit is refused', async ({ browser }) => {
    test.setTimeout(150_000);
    const stack = await startStack({ env: { MAX_UPLOAD_MB: '1', MAX_BIG_UPLOAD_MB: '8', BIG_DAILY_MB: '12', BIG_MIN_FREE_MB: '0' } });
    try {
      const { a, b } = await pairWith(browser, stack);
      const data = randomBytes(3 * 1024 * 1024 + 99);
      await pickFile(a, 'File', { name: 'large.bin', mimeType: 'application/octet-stream', buffer: data });
      await expect(a.page.locator('.pv-note')).toContainText('Large file');
      await expect(a.page.locator('.pv-note')).toContainText('24 hours');
      await a.page.getByRole('button', { name: 'Send' }).click();
      const fb = b.page.locator('.fb').last();
      await expect(fb).toContainText('large.bin', { timeout: 60_000 });
      await expect(fb).toContainText('24 h');
      expect(stack.sql('select big, expires_at is not null from media')).toBe('t|t');
      const dl = b.page.waitForEvent('download', { timeout: 60_000 });
      await fb.click();
      const got = await content(await dl);
      expect(sha(got)).toBe(sha(data));
      // over the big limit: the preview says so and Send stays disabled
      await pickFile(a, 'File', { name: 'huge.bin', mimeType: 'application/octet-stream', buffer: randomBytes(9 * 1024 * 1024) });
      await expect(a.page.locator('.pv-note.err')).toContainText("can't be sent");
      await expect(a.page.getByRole('button', { name: 'Send' })).toBeDisabled();
    } finally {
      await closeContexts();
      await stack.stop();
    }
  });
});
