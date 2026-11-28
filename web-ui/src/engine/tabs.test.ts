// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { MemoryLocks, WebLocksProvider, type LockProvider } from './locks';
import { unb64 } from './util';
import type { EngineOptions } from './types';

// Newer Node versions ship navigator.locks; these tests model a browser without it (and pass their own lock providers), so hide it here.
beforeAll(() => {
  Object.defineProperty(globalThis.navigator, 'locks', { value: undefined, configurable: true, writable: true });
});
afterAll(() => {
  delete (globalThis.navigator as { locks?: unknown }).locks;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
/** (skId, n) of a sealed envelope: bytes 2..10. */
const pairOf = (b64env: string) => Buffer.from(unb64(b64env).subarray(2, 10)).toString('hex');

async function twoEngines(locks: LockProvider | undefined, extra: Partial<EngineOptions> = {}) {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const mk = () => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, ackDebounceMs: 5, ...(locks ? { locks } : { allowUnlockedSingleTab: true }), ...extra });
  const e1 = await mk();
  await e1.onboard({ setupToken: 't' });
  const chatId = await e1.createChat('group', 'G');
  const e2 = await mk(); // second "tab" on the same account and store
  return { be, store, e1, e2, chatId, mk };
}

describe('multi-tab: exclusive per-account lock', () => {
  it('the second engine is passive and read-only: nothing is sealed, nothing is sent', { timeout: 30_000 }, async () => {
    const { be, e1, e2, chatId } = await twoEngines(new MemoryLocks());
    const states: string[] = [];
    e2.events.on('tabState', (p) => states.push(p.state));
    expect([e1.tabState, e2.tabState]).toEqual(['active', 'passive']);
    await e1.start();
    await e2.start();
    await until('e1 online', () => e1.connectionState === 'connected');
    expect(e2.connectionState).toBe('stopped'); // no socket for the passive engine
    expect(be.sockets.size).toBe(1);
    const calls: (() => Promise<unknown>)[] = [() => e2.sendText(chatId, 'x'), () => e2.createChat('direct'), () => e2.createInvite(chatId), () => e2.setDraft(chatId, 'd'), () => e2.setProfile({ name: 'n' })];
    for (const call of calls) {
      await expect(Promise.resolve().then(call)).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    }
    expect(e2.internals.ctx.outbox.size).toBe(0);
    e2.reportViewed(chatId, 5); // silently ignored
    expect(e2.sendCallSignal('u', 'c', new Uint8Array([1]))).toBe(false);
    expect(states).toEqual([]);
    await e1.stop();
    await e2.stop();
  });

  it('failover: when the holder stops, the passive engine reloads the store first and continues the chain with no (skId,n) reuse', { timeout: 60_000 }, async () => {
    const { be, e1, e2, chatId } = await twoEngines(new MemoryLocks());
    await e1.start();
    await e2.start();
    await until('e1 online', () => e1.connectionState === 'connected');
    // e2 loaded the (empty) sender state earlier: a stale copy that must NOT be used after the failover
    const stale = await e2.internals.ctx.keys.loadSender(chatId);
    expect(stale!.chain.n).toBe(0);
    for (let i = 0; i < 3; i++) await e1.sendText(chatId, `a${i}`);
    await until('sent', () => be.distinctSent === 3);
    const states: string[] = [];
    e2.events.on('tabState', (p) => states.push(p.state));
    await e1.stop();
    await until('promoted', () => e2.tabState === 'active');
    expect(states).toEqual(['active']);
    // state written by e1 is visible in e2 (reloaded from the store before activation)
    expect((await e2.loadLatest(chatId, 10)).messages.map((m) => (m.body as { text: string }).text)).toEqual(['a0', 'a1', 'a2']);
    await until('e2 online', () => e2.connectionState === 'connected');
    for (let i = 0; i < 3; i++) await e2.sendText(chatId, `b${i}`);
    await until('e2 sent', () => be.distinctSent === 6);
    const pairs = [...new Map(be.received.map((r) => [r.clientMsgId, pairOf(r.envelope)])).values()];
    expect(new Set(pairs).size).toBe(6); // no counter reuse across the failover
    await e2.stop();
  });

  it('with allowUnlockedSingleTab (no Web Locks) the sender state is re-read from the store before every seal (no reuse between two live engines)', { timeout: 30_000 }, async () => {
    const { e1, e2, chatId } = await twoEngines(undefined);
    expect([e1.tabState, e2.tabState]).toEqual(['active', 'active']);
    await e2.internals.ctx.keys.loadSender(chatId); // would be a stale cache
    for (let i = 0; i < 4; i++) {
      await e1.sendText(chatId, `x${i}`);
      await e2.sendText(chatId, `y${i}`);
    }
    const pairs = [...e1.internals.ctx.outbox.values(), ...e2.internals.ctx.outbox.values()].map((o) => Buffer.from(o.envelope.subarray(2, 10)).toString('hex'));
    expect(pairs.length).toBe(8);
    expect(new Set(pairs).size).toBe(8);
    await e1.stop();
    await e2.stop();
  });
});

describe('lock providers', () => {
  it('Web Locks provider: ifAvailable semantics and queued promotion', async () => {
    const held = new Set<string>();
    const queue: { name: string; run: () => void }[] = [];
    const fake = {
      request(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<unknown>): Promise<unknown> {
        return new Promise((resolve) => {
          const go = () => {
            held.add(name);
            void cb({}).finally(() => {
              held.delete(name);
              queue.shift()?.run();
              resolve(undefined);
            });
          };
          if (!held.has(name)) return go();
          if (opts.ifAvailable) return void cb(null).then(resolve);
          queue.push({ name, run: go });
        });
      },
    };
    const p = new WebLocksProvider(fake);
    const a = await p.tryAcquire('x');
    expect(a).not.toBeNull();
    expect(await p.tryAcquire('x')).toBeNull();
    const ctl = new AbortController();
    const waiting = p.waitAcquire('x', ctl.signal);
    a!.release();
    const b = await waiting;
    expect(b).not.toBeNull();
    expect(await p.tryAcquire('x')).toBeNull();
    b!.release();
  });
});

describe('lock loss, shutdown, re-entrancy, unsupported browsers', () => {
  /** A high-water store whose reads can be held open: freezes sealInto after it started (inside the chat mutex). */
  const gated = () => {
    let release: () => void = () => undefined;
    let armed = false;
    let reached: () => void = () => undefined;
    const reachedP = new Promise<void>((r) => (reached = r));
    const hw = {
      durable: true,
      async get() {
        if (armed) {
          armed = false;
          reached();
          await new Promise<void>((r) => (release = r));
        }
        return undefined;
      },
      set: () => undefined,
    };
    return { hw, arm: () => (armed = true), reachedP, open: () => release() };
  };

  async function active(extra: Partial<EngineOptions> = {}) {
    const ml = new MemoryLocks();
    const g = gated();
    const r = await twoEngines(ml, { highWater: g.hw, ...extra });
    await r.e2.stop(); // drop the passive second tab so it cannot be promoted when e1 releases
    await r.e1.start();
    await until('online', () => r.e1.connectionState === 'connected');
    await sleep(40);
    return { ...r, ml, g, lockName: 'engine:' + r.e1.me.userId };
  }

  it('a lost lock makes the engine passive at once and an in-flight seal does not apply or send', { timeout: 30_000 }, async () => {
    const { be, store, e1, chatId, ml, g, lockName } = await active();
    const nBefore = (await e1.internals.ctx.keys.loadSender(chatId))!.chain.n;
    const states: string[] = [];
    e1.events.on('tabState', (p) => states.push(p.state));
    g.arm();
    const sending = e1.sendText(chatId, 'in flight').then(() => 'sent', (e: { code: string }) => e.code);
    await g.reachedP; // sealInto is running
    const thief = ml.revoke(lockName); // the lock is taken away by someone else
    expect(e1.tabState).toBe('passive'); // immediately
    expect(states).toEqual(['passive']);
    g.open();
    expect(await sending).toBe('PASSIVE_TAB');
    expect(await store.listOutbox()).toEqual([]); // nothing persisted
    expect(be.frames.some((f) => f.t === 'send')).toBe(false);
    const sender = await e1.internals.ctx.store.getSecret(`sender:${chatId}`);
    expect(sender).toBeDefined();
    e1.internals.ctx.keys.reset();
    expect((await e1.internals.ctx.keys.loadSender(chatId))!.chain.n).toBe(nBefore); // chain state untouched
    thief.release();
    await e1.stop();
  });

  it('stop() waits for an in-flight seal before releasing the lock; the seal is aborted before it applies', { timeout: 30_000 }, async () => {
    const { store, e1, chatId, ml, g, lockName } = await active();
    g.arm();
    const sending = e1.sendText(chatId, 'in flight').then(() => 'sent', (e: { code: string }) => e.code);
    await g.reachedP;
    let stopped = false;
    const stopP = e1.stop().then(() => (stopped = true));
    await sleep(50);
    expect(stopped).toBe(false); // still draining
    expect(await ml.tryAcquire(lockName)).toBeNull(); // lock NOT released while the seal is in progress
    g.open();
    expect(await sending).toBe('PASSIVE_TAB');
    await stopP;
    const h = await ml.tryAcquire(lockName);
    expect(h).not.toBeNull(); // released only now
    h!.release();
    expect(await store.listOutbox()).toEqual([]);
  });

  it('acquireRole is re-entrancy safe: concurrent callers share one acquisition and the engine ends active', async () => {
    let tries = 0;
    class Counting extends MemoryLocks {
      override async tryAcquire(name: string) {
        tries++;
        await sleep(20);
        return super.tryAcquire(name);
      }
    }
    const { e1, e2 } = await twoEngines(new Counting());
    await e2.stop();
    await e1.stop(); // holder released
    tries = 0;
    const x = e1 as unknown as { acquireRole(): Promise<void> };
    await Promise.all([x.acquireRole(), x.acquireRole(), x.acquireRole()]);
    expect(tries).toBe(1);
    expect(e1.tabState).toBe('active');
    await e1.stop();
  });

  it("without Web Locks (and no explicit opt-in) the engine is 'unsupported': read-only, never seals", async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const base = { store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null } as const;
    const a = await Engine.create({ ...base, allowUnlockedSingleTab: true });
    await a.onboard({ setupToken: 't' });
    const chatId = await a.createChat('group', 'G');
    await a.stop();
    const u = await Engine.create(base); // Node has no navigator.locks
    expect(u.tabState).toBe('unsupported');
    await u.start();
    expect(u.connectionState).toBe('stopped');
    await expect(Promise.resolve().then(() => u.sendText(chatId, 'x'))).rejects.toMatchObject({ code: 'PASSIVE_TAB', data: { tabState: 'unsupported' } });
    expect(u.listChats().length).toBe(1); // reads work
    await u.stop();
  });
});

describe('legacy chats without a trusted set', () => {
  it('are migrated to [self] + verified contacts, never trust-all', async () => {
    const { addPeer } = await import('./peer.test-util');
    const { put } = await import('../store/types');
    const { e1, store, chatId, mk } = await twoEngines(new MemoryLocks());
    const ok = await addPeer(e1, chatId, { trust: 'verified', chatTrusted: false });
    const weak = await addPeer(e1, chatId, { trust: 'unverified', chatTrusted: false });
    const chat = e1.internals.ctx.chats.get(chatId)!;
    await e1.internals.ctx.apply([put('chats', { ...chat, trustedUsers: undefined })]);
    await e1.stop();
    void store;
    const e2 = await mk();
    const t = e2.internals.ctx.chats.get(chatId)!.trustedUsers!;
    expect(t.sort()).toEqual([e2.me.userId, ok.userId].sort());
    expect(t).not.toContain(weak.userId);
    expect(e2.internals.ctx.chatsvc.isChatTrusted(chatId, weak.userId)).toBe(false);
    await e2.stop();
  });
});
