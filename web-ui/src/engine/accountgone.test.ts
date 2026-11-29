// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';

vi.setConfig({ testTimeout: 30_000 });

const waitFor = async (what: string, fn: () => unknown, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function up() {
  const be = new FakeBackend();
  const env = new ManualEnv();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env, storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 'tok' });
  await e.start();
  await waitFor('connected', () => e.connectionState === 'connected');
  const events: unknown[] = [];
  e.events.on('accountGone', (p) => events.push(p.reason));
  /** Drop the socket; the next connect finds the cookie gone and tries to log in again. Repeats until `be.logins` reaches n. */
  const failUntil = async (n: number) => {
    be.meStatus = 401;
    while (be.logins < n) {
      const before = be.logins;
      if (e.connectionState === 'connected') be.dropAll();
      await waitFor('a login attempt', () => be.logins > before || be.logins >= n, 5000).catch(() => env.fireOnline());
      await waitFor('settled', () => be.logins >= n || e.connectionState === 'waiting');
      if (be.logins < n) env.fireOnline();
    }
    await waitFor('engine idle after the last attempt', () => e.connectionState !== 'connecting');
  };
  return { be, env, e, events, failUntil };
}

describe('account gone detection', () => {
  it('3 consecutive 401 invalid_credentials logins (fresh challenge each) -> event + getter; a later success clears it', async () => {
    const t = await up();
    t.be.loginPlan = [1, 2, 3].map(() => ({ status: 401, error: 'invalid_credentials' }));
    const c0 = t.be.challenges;
    await t.failUntil(3);
    await waitFor('event', () => t.events.length > 0);
    expect(t.events).toEqual(['missing']);
    expect(t.e.accountGone).toBe('missing');
    expect(t.be.challenges - c0).toBe(3); // every attempt asked for its own challenge
    // the server knows the account again (restored): the next login works and the state heals
    t.be.loginPlan = [];
    t.env.fireOnline();
    await waitFor('healed', () => t.e.accountGone === null);
    expect(t.events).toEqual(['missing', null]);
    await t.e.stop();
  });

  it('two 401s then success -> no event, and the streak starts over afterwards', async () => {
    const t = await up();
    t.be.loginPlan = [{ status: 401, error: 'invalid_credentials' }, { status: 401, error: 'invalid_credentials' }];
    await t.failUntil(2);
    await waitFor('reconnected', () => t.e.connectionState === 'connected');
    expect(t.events).toEqual([]);
    // two more failures after the success are still only 2 in a row
    t.be.loginPlan = [{ status: 401, error: 'invalid_credentials' }, { status: 401, error: 'invalid_credentials' }];
    await t.failUntil(t.be.logins + 2);
    await waitFor('reconnected again', () => t.e.connectionState === 'connected');
    expect(t.e.accountGone).toBeNull();
    expect(t.events).toEqual([]);
    await t.e.stop();
  });

  it('network errors, 5xx, 429, origin_denied and a proxy 401 without invalid_credentials never count, and they break a streak', async () => {
    const t = await up();
    t.be.loginPlan = [
      { status: 401, error: 'invalid_credentials' },
      { status: 401, error: 'invalid_credentials' },
      { status: 0 },
      { status: 401, error: 'invalid_credentials' },
      { status: 401, error: 'invalid_credentials' },
      { status: 502 },
      { status: 500, error: 'internal' },
      { status: 429, error: 'try_later' },
      { status: 403, error: 'origin_denied' },
      { status: 401 }, // e.g. a gateway's own 401 page
      { status: 401 },
      { status: 401 },
    ];
    await t.failUntil(12);
    expect(t.e.accountGone).toBeNull();
    expect(t.events).toEqual([]);
    await t.e.stop();
  });

  it('403 disabled -> event at once with reason disabled', async () => {
    const t = await up();
    t.be.loginPlan = [{ status: 403, error: 'disabled' }];
    await t.failUntil(1);
    await waitFor('event', () => t.events.length > 0);
    expect(t.events).toEqual(['disabled']);
    expect(t.e.accountGone).toBe('disabled');
    await t.e.stop();
  });
});

describe('deleteAccount', () => {
  it('deleted: 204 -> "deleted", and the engine stops without announcing a disabled account', async () => {
    const t = await up();
    expect(await t.e.deleteAccount()).toBe('deleted');
    expect(t.be.deleteMeCalls).toBe(1);
    expect(t.e.accountGone).toBeNull();
    expect(t.events).toEqual([]);
    await t.e.stop();
  });

  it('last_admin -> "last-admin"; network -> "offline"; 500 -> "offline"; engine keeps running', async () => {
    const t = await up();
    t.be.deleteMe = { status: 400, error: 'last_admin' };
    expect(await t.e.deleteAccount()).toBe('last-admin');
    t.be.deleteMe = { status: 500, error: 'internal' };
    expect(await t.e.deleteAccount()).toBe('offline');
    t.be.deleteMe = { status: 204 };
    t.be.down = true;
    expect(await t.e.deleteAccount()).toBe('offline');
    await t.e.stop();
  });

  it('401 while unlocked: one silent login, then the delete is retried; still 401 -> "no-session"', async () => {
    const t = await up();
    t.be.deleteMePlan = [{ status: 401, error: 'unauthorized' }]; // cookie gone; the retry after the login lands
    expect(await t.e.deleteAccount()).toBe('deleted');
    expect(t.be.logins).toBe(1);
    expect(t.be.deleteMeCalls).toBe(2);
    const u = await up();
    u.be.deleteMe = { status: 401, error: 'unauthorized' };
    expect(await u.e.deleteAccount()).toBe('no-session');
    expect(u.be.logins).toBe(1);
    // the account is unknown to the server: the login itself is refused
    const v = await up();
    v.be.deleteMe = { status: 401, error: 'unauthorized' };
    v.be.loginPlan = [{ status: 401, error: 'invalid_credentials' }];
    expect(await v.e.deleteAccount()).toBe('no-session');
    expect(v.e.accountGone).toBeNull(); // one refusal is not enough, and a requested deletion is not news
    await Promise.all([t.e.stop(), u.e.stop(), v.e.stop()]);
  });

  it('locked: no silent login is tried (no keys); 401 -> "no-session", 204 -> "deleted"', async () => {
    const t = await up();
    await t.e.enableAppLock('correct horse');
    await t.e.lock();
    expect(t.e.sessionState).toBe('locked');
    t.be.deleteMe = { status: 401, error: 'unauthorized' };
    expect(await t.e.deleteAccount()).toBe('no-session');
    expect(t.be.logins).toBe(0);
    t.be.deleteMe = { status: 204 };
    expect(await t.e.deleteAccount()).toBe('deleted');
    expect(t.be.logins).toBe(0);
  });
});
