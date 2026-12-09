/**
 * Calls e2e: the call_seen wake-up path against the real server and a local push sink. B registers a push subscription whose endpoint is
 * a node HTTP server (the server runs with PUSH_TEST_ALLOW_PRIVATE_TARGETS=1, tests only). While B's page is alive it acks every `call` frame
 * (call_seen) and NO push may leave; while B's page is frozen (CDP Page.setWebLifecycleState, the socket stays open) there is no ack and
 * the server must send the call push after ~2 s.
 * CDP Page.setWebLifecycleState 'frozen' was tried first: headless Chromium (Playwright) ignores it (page.evaluate still runs), so the
 * suspension is simulated one layer below: the context's /ws route swallows the `call` frames the server sends to B (no ack is ever
 * produced, the socket and the session stay open) -- the exact condition the server's ack timer detects.
 */
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, newUser, setupAdmin, createInvite, joinViaLink, test as base, type User } from './fixtures';
import { startCallStack } from './calls.stack';
import { callButton, dialog, filterWs, hookPcs, status } from './calls.helpers';
import type { Stack } from './stack';

const test = base.extend<{ pushStack: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  pushStack: async ({}, use) => {
    const s = await startCallStack('udp', { PUSH_TEST_ALLOW_PRIVATE_TARGETS: '1' });
    await use(s);
    await s.stop();
  },
});

/** Replaces the browser push stack of the context: permission granted, subscribe() returns the sink endpoint with a real P-256 key. */
async function mockPush(u: User, endpoint: string): Promise<void> {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  await u.ctx.addInitScript(
    ({ endpoint, raw }) => {
      const w = window as unknown as Record<string, unknown>;
      w.PushManager ??= class {};
      w.Notification ??= class {};
      const N = w.Notification as unknown as { permission: string; requestPermission: () => Promise<string> };
      Object.defineProperty(N, 'permission', { get: () => 'granted', configurable: true });
      N.requestPermission = async () => 'granted';
      let sub: unknown = null;
      const PM = (w.PushManager as { prototype: Record<string, unknown> }).prototype;
      PM.subscribe = async () => {
        sub = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: raw, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } }), unsubscribe: async () => ((sub = null), true) };
        return sub;
      };
      PM.getSubscription = async () => sub;
    },
    { endpoint, raw },
  );
}

test('call_seen: a live callee acks (no push); a frozen callee gets the call push within 3 s', async ({ browser, pushStack, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP Page.setWebLifecycleState is Chromium only; WebKit desktop lacks the Push API surface the mock replaces');
  test.setTimeout(120_000);
  const pushes: { at: number; headers: IncomingHttpHeaders }[] = [];
  const sink = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      pushes.push({ at: Date.now(), headers: req.headers });
      res.writeHead(201).end();
    });
  });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
  try {
    const endpoint = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/push/callee`;
    const a = await newUser(browser, pushStack, 'Alice');
    const b = await newUser(browser, pushStack, 'Bob');
    await mockPush(b, endpoint);
    await setupAdmin(a, pushStack);
    await joinViaLink(b, await createInvite(a));
    await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await b.page.goto('/settings');
    await b.page.getByRole('switch', { name: 'Notifications' }).click();
    await expect(b.page.getByRole('switch', { name: 'Notifications' })).toHaveAttribute('aria-checked', 'true');
    expect(pushStack.sql('select count(*) from push_subscriptions')).toBe('1');
    await b.page.goBack();
    await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await hookPcs(a.page);
    // B's socket sits behind a filter that swallows call frames while `suspended` (see the header): the socket stays open
    let suspended = false;
    await filterWs(b.ctx, () => suspended);
    await b.page.reload();
    await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();

    // 1. live page: the ack cancels the timer, nothing may reach the sink (waits past the 2 s timer)
    await callButton(a).click();
    await expect(status(b)).toHaveText('Incoming call');
    const calledAt = Date.now();
    await expect.poll(() => Date.now() - calledAt, { timeout: 8_000, intervals: [250] }).toBeGreaterThan(4_000);
    expect(pushes.length, 'no push while the callee page acked').toBe(0);
    await dialog(a).getByRole('button', { name: /End call|Cancel/ }).first().click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });

    // 2. frozen page: JS stops, the socket stays open, no call_seen
    suspended = true;
    const t0 = Date.now();
    await callButton(a).click();
    await expect.poll(() => pushes.length, { timeout: 3_500, intervals: [50, 100], message: 'call push leaves within ~2 s of the call (limit 3.5 s)' }).toBeGreaterThan(0);
    const ms = pushes[0]!.at - t0;
    console.log(`CALL_SEEN frozen callee: push reached the sink ${ms} ms after the Call click`);
    expect(ms).toBeLessThanOrEqual(3_500);
    expect(pushes[0]!.headers['topic'], 'call topic header').toBeTruthy();
    expect(pushes[0]!.headers['urgency']).toBe('high');
    suspended = false;
    // the thawed page still gets the ring (ring resend every 5 s while ringing)
    await expect(status(b)).toHaveText('Incoming call', { timeout: 15_000 });
    await dialog(a).getByRole('button', { name: /End call|Cancel/ }).first().click();
  } finally {
    sink.close();
  }
});
