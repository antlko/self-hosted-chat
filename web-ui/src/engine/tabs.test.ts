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

describe('takeOver ("Use here")', () => {
  const texts = async (e: Engine, chatId: string) => (await e.loadLatest(chatId, 50)).messages.map((m) => (m.body as { text: string }).text);

  it('steals the lock: old holder turns passive and cannot send, the thief is active, sees the old holder\'s writes and can send', { timeout: 60_000 }, async () => {
    const { be, e1, e2, chatId } = await twoEngines(new MemoryLocks());
    await e1.start();
    await e2.start();
    await until('e1 online', () => e1.connectionState === 'connected');
    const stale = await e2.internals.ctx.keys.loadSender(chatId); // stale cache that must not survive the takeover
    expect(stale!.chain.n).toBe(0);
    for (let i = 0; i < 3; i++) await e1.sendText(chatId, `a${i}`);
    await until('sent', () => be.distinctSent === 3);
    const s1: string[] = [];
    const s2: string[] = [];
    e1.events.on('tabState', (p) => s1.push(p.state));
    e2.events.on('tabState', (p) => s2.push(p.state));
    await e2.takeOver();
    expect([e1.tabState, e2.tabState]).toEqual(['passive', 'active']);
    expect(s1).toEqual(['passive']);
    expect(s2).toEqual(['active']);
    await expect(Promise.resolve().then(() => e1.sendText(chatId, 'nope'))).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    expect(await texts(e2, chatId)).toEqual(['a0', 'a1', 'a2']);
    await until('e2 online', () => e2.connectionState === 'connected');
    expect(e1.connectionState).toBe('stopped');
    for (let i = 0; i < 3; i++) await e2.sendText(chatId, `b${i}`);
    await until('e2 sent', () => be.distinctSent === 6);
    const pairs = [...new Map(be.received.map((r) => [r.clientMsgId, pairOf(r.envelope)])).values()];
    expect(new Set(pairs).size).toBe(6);
    // the loser re-queued: it is promoted again when the thief goes away
    await e2.stop();
    await until('e1 promoted back', () => e1.tabState === 'active');
    await e1.stop();
  });

  it('no double acquisition when the thief had its own queued waiter; no-op when already active; concurrent calls coalesce', { timeout: 60_000 }, async () => {
    let steals = 0;
    class Counting extends MemoryLocks {
      override async steal(name: string) {
        steals++;
        return super.steal(name);
      }
    }
    const ml = new Counting();
    const { e1, e2 } = await twoEngines(ml);
    await e1.start();
    await e2.start(); // e2 now has a queued waiter
    await e1.takeOver(); // active already: no-op
    expect(steals).toBe(0);
    await Promise.all([e2.takeOver(), e2.takeOver(), e2.takeOver()]);
    expect(steals).toBe(1);
    expect([e1.tabState, e2.tabState]).toEqual(['passive', 'active']);
    await e2.takeOver(); // no-op
    expect(steals).toBe(1);
    // e2's old waiter was aborted: releasing e2's lock hands it to e1 (a leftover waiter would have grabbed it first and double-held)
    await e2.stop();
    await until('e1 promoted', () => e1.tabState === 'active');
    expect(e2.tabState).toBe('passive');
    await e1.stop();
    const h = await ml.tryAcquire('engine:' + e1.me.userId);
    expect(h).not.toBeNull(); // nobody still holds it
    h!.release();
  });

  it('a steal during an in-flight seal: the old holder\'s seal is refused and nothing of it leaks; the thief continues the chain without reuse', { timeout: 60_000 }, async () => {
    const g = (() => {
      let release: () => void = () => undefined;
      let armed = false;
      let reached: () => void = () => undefined;
      const reachedP = new Promise<void>((r) => (reached = r));
      return {
        hw: {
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
        },
        arm: () => (armed = true),
        reachedP,
        open: () => release(),
      };
    })();
    const ml = new MemoryLocks();
    const be = new FakeBackend();
    const store = new MemoryStore();
    const mk = (extra: Partial<EngineOptions>) => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, ackDebounceMs: 5, locks: ml, ...extra });
    const e1 = await mk({ highWater: g.hw });
    await e1.onboard({ setupToken: 't' });
    const chatId = await e1.createChat('group', 'G');
    const e2 = await mk({});
    await e1.start();
    await e2.start();
    await until('online', () => e1.connectionState === 'connected');
    await e1.sendText(chatId, 'before');
    await until('sent', () => be.distinctSent === 1);
    g.arm();
    const sending = e1.sendText(chatId, 'in flight').then(() => 'sent', (e: { code: string }) => e.code);
    await g.reachedP; // e1's sealInto is mid-flight
    await e2.takeOver();
    expect(e1.tabState).toBe('passive');
    g.open();
    expect(await sending).toBe('PASSIVE_TAB');
    expect(await texts(e2, chatId)).toEqual(['before']);
    await until('e2 online', () => e2.connectionState === 'connected');
    await e2.sendText(chatId, 'after');
    await until('e2 sent', () => be.distinctSent === 2);
    const pairs = [...new Map(be.received.map((r) => [r.clientMsgId, pairOf(r.envelope)])).values()];
    expect(new Set(pairs).size).toBe(2);
    expect(be.distinctSent).toBe(2); // the refused seal never reached the server
    await e2.stop();
    await e1.stop();
  });

  it('racing a normal promotion: only one lock is ever held; racing stop(): the stolen lock is released', { timeout: 60_000 }, async () => {
    const ml = new MemoryLocks();
    const { e1, e2 } = await twoEngines(ml);
    await e1.start();
    await e2.start();
    const lockName = 'engine:' + e1.me.userId;
    // e1 releases (promotion of e2 starts) while e2 also calls takeOver
    const stopP = e1.stop();
    await Promise.all([e2.takeOver(), stopP]);
    expect(e2.tabState).toBe('active');
    expect(await ml.tryAcquire(lockName)).toBeNull(); // held by e2, once
    // stop() racing takeOver: e1 (passive again, queued) steals, then stops at once
    await e1.start();
    const take = e1.takeOver().then(() => 'ok', (e: { code: string }) => e.code);
    await e1.stop();
    await take;
    expect(e1.tabState).toBe('passive');
    await e2.stop();
    const h = await ml.tryAcquire(lockName);
    expect(h).not.toBeNull(); // nothing leaked
    h!.release();
  });

  it('a failed takeover (load throws once) leaves the engine queued: the next takeOver() succeeds', { timeout: 60_000 }, async () => {
    const { e1, e2 } = await twoEngines(new MemoryLocks());
    await e1.start();
    await e2.start();
    const real = e2.internals.ctx.session.refresh.bind(e2.internals.ctx.session);
    let fail = true;
    e2.internals.ctx.session.refresh = async () => {
      if (fail) {
        fail = false;
        throw new Error('boom');
      }
      return real();
    };
    await expect(e2.takeOver()).rejects.toThrow('boom');
    expect(e2.tabState).toBe('passive');
    await e2.takeOver();
    expect([e1.tabState, e2.tabState]).toEqual(['passive', 'active']);
    await e2.stop();
    await e1.stop();
  });

  it('steal() returning null rejects, and a later takeOver() works', { timeout: 60_000 }, async () => {
    let refuse = true;
    class Refusing extends MemoryLocks {
      override async steal(name: string) {
        if (refuse) {
          refuse = false;
          return null;
        }
        return super.steal(name);
      }
    }
    const { e1, e2 } = await twoEngines(new Refusing());
    await e1.start();
    await e2.start();
    await expect(e2.takeOver()).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    expect(e1.tabState).toBe('active');
    await e2.takeOver();
    expect(e2.tabState).toBe('active');
    await e2.stop();
    await e1.stop();
  });

  it('stop() landing while the steal is in flight: the stolen lock is released and the engine stays passive', { timeout: 60_000 }, async () => {
    let openGate: () => void = () => undefined;
    let inSteal: () => void = () => undefined;
    const stealing = new Promise<void>((r) => (inSteal = r));
    class Gated extends MemoryLocks {
      override async steal(name: string) {
        inSteal();
        await new Promise<void>((r) => (openGate = r));
        return super.steal(name);
      }
    }
    const ml = new Gated();
    const { e1, e2 } = await twoEngines(ml);
    await e1.start();
    await e2.start();
    const take = e2.takeOver().then(() => 'ok', (e: { code: string }) => e.code);
    await stealing;
    const stopP = e2.stop();
    openGate();
    await stopP;
    await take;
    expect(e2.tabState).toBe('passive');
    // the lock was released again (e1 was robbed, re-queued and now gets it back); e2 holds nothing and has no waiter
    await until('e1 active again', () => e1.tabState === 'active');
    await e1.stop();
    const h = await ml.tryAcquire('engine:' + e1.me.userId);
    expect(h).not.toBeNull();
    h!.release();
  });

  it('lost during load (third party steals while we promote): stays passive, re-queued, takeOver resolves; promoted in queue order when the thief leaves', { timeout: 60_000 }, async () => {
    const ml = new MemoryLocks();
    const { e1, e2 } = await twoEngines(ml);
    await e1.start();
    await e2.start();
    const lockName = 'engine:' + e1.me.userId;
    let thief: { release(): void } | undefined;
    const real = e2.internals.ctx.session.refresh.bind(e2.internals.ctx.session);
    e2.internals.ctx.session.refresh = async () => {
      e2.internals.ctx.session.refresh = real;
      thief = ml.revoke(lockName); // a third party takes the lock while e2 is loading
      return real();
    };
    await e2.takeOver();
    expect(thief).toBeDefined();
    expect(e2.tabState).toBe('passive');
    thief!.release();
    await until('e1 (queued first) is promoted', () => e1.tabState === 'active');
    expect(e2.tabState).toBe('passive');
    await e1.stop();
    await until('e2 promoted from its re-queued waiter', () => e2.tabState === 'active');
    await e2.stop();
  });

  it('victim sealed and marked a counter but its persist is refused after the steal: the thief rotates (no counter reuse)', { timeout: 60_000 }, async () => {
    const marks = new Map<string, number>();
    let gateOn = false;
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const reachedP = new Promise<void>((r) => (reached = r));
    const hw = {
      durable: true,
      async get(k: string) {
        return marks.get(k);
      },
      async set(k: string, n: number) {
        marks.set(k, n);
        if (gateOn) {
          gateOn = false;
          reached();
          await new Promise<void>((r) => (release = r));
        }
      },
    };
    const { be, e1, e2, chatId } = await twoEngines(new MemoryLocks(), { highWater: hw });
    await e1.start();
    await e2.start();
    await until('online', () => e1.connectionState === 'connected');
    await e1.sendText(chatId, 'before');
    await until('sent', () => be.distinctSent === 1);
    gateOn = true;
    const sending = e1.sendText(chatId, 'in flight').then(() => 'sent', (e: { code: string }) => e.code);
    await reachedP; // counter issued and its high-water mark durable, chain row not persisted
    const rotations: string[] = [];
    e2.events.on('rotation', (p) => rotations.push(p.reason));
    await e2.takeOver();
    release();
    expect(await sending).toBe('PASSIVE_TAB');
    await until('e2 online', () => e2.connectionState === 'connected');
    await e2.sendText(chatId, 'after');
    await until('e2 sent', () => be.distinctSent === 2);
    expect(rotations).toEqual(['rollback']); // the mark ran ahead of the stored chain
    const pairs = [...new Map(be.received.map((r) => [r.clientMsgId, pairOf(r.envelope)])).values()];
    expect(new Set(pairs).size).toBe(2);
    await e2.stop();
    await e1.stop();
  });

  it("'unsupported' (no Web Locks) rejects, and a stopped engine rejects instead of pretending", async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const base = { store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null } as const;
    const a = await Engine.create({ ...base, allowUnlockedSingleTab: true });
    await a.onboard({ setupToken: 't' });
    await a.stop();
    const u = await Engine.create(base);
    expect(u.tabState).toBe('unsupported');
    await expect(u.takeOver()).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    await u.stop();
    const { e1, e2 } = await twoEngines(new MemoryLocks());
    await e2.stop();
    await expect(e2.takeOver()).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    await e1.stop();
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
  it('Web Locks provider: steal jumps the queue, the previous holder gets onLost, queued waiters stay behind the thief', async () => {
    type Req = { run: () => void };
    let holder: { reject: (e: unknown) => void } | undefined;
    const queue: Req[] = [];
    const grant = (cb: (l: unknown) => Promise<unknown>, resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
      const me = { reject };
      holder = me;
      void cb({}).then(() => {
        if (holder === me) holder = undefined;
        queue.shift()?.run();
        resolve(undefined);
      });
    };
    const fake = {
      request(_name: string, opts: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<unknown>): Promise<unknown> {
        return new Promise((resolve, reject) => {
          if (opts.steal) {
            const prev = holder;
            holder = undefined;
            prev?.reject(new DOMException('stolen', 'AbortError'));
            return grant(cb, resolve, reject);
          }
          if (!holder) return grant(cb, resolve, reject);
          if (opts.ifAvailable) return void cb(null).then(resolve);
          queue.push({ run: () => grant(cb, resolve, reject) });
        });
      },
    };
    const p = new WebLocksProvider(fake);
    const a = await p.tryAcquire('x');
    let lostA = 0;
    a!.onLost(() => lostA++);
    const waiting = p.waitAcquire('x', new AbortController().signal);
    const thief = await p.steal('x');
    expect(thief).not.toBeNull();
    await until('victim told', () => lostA === 1);
    let waiterGot = false;
    void waiting.then(() => (waiterGot = true));
    await sleep(20); // negative check: the waiter must NOT be granted while the thief holds the lock
    expect(waiterGot).toBe(false); // still queued behind the thief
    a!.release(); // releasing a lost handle is harmless
    thief!.release();
    expect(await waiting).not.toBeNull();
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
