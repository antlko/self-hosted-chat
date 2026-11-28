// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createInlineClient } from './client';
import { IndexCore } from './core';
import { doc, makeCore, q, testSealer } from './core.test-util';
import { createHandler } from './handler';
import { deriveIndexKey } from './sealer';
import { MemoryIndexStorage, deleteIdbIndex } from './storage';
import { installWipe } from '../features/search/wipe';

const keyOf = (n: number) => deriveIndexKey(new Uint8Array(32).fill(n));
const te = new TextEncoder();
const MASTER = Uint8Array.from([9, 9, 9, 9]);

async function seeded(storage: MemoryIndexStorage) {
  await storage.putMeta('master', MASTER);
  const h = createHandler(async () => storage);
  await h.init(await keyOf(1));
  await h.addDocs([doc('a', 1, 'hello there world')]);
  await h.flush();
  return h;
}

describe('reset keeps the master key blob (review 1)', () => {
  it('wrong key: chunks + state are dropped, master survives, index usable again', async () => {
    const storage = new MemoryIndexStorage();
    await seeded(storage);
    expect(storage.chunks.size).toBeGreaterThan(0);
    const h2 = createHandler(async () => storage);
    const r = await h2.init(await keyOf(2));
    expect(r.reset).toBe(true);
    expect(storage.meta.get('master')).toEqual(MASTER);
    expect(storage.chunks.size).toBe(0);
    await h2.addDocs([doc('a', 5, 'fresh start')]);
    await h2.flush();
    expect((await h2.search(q('fresh '))).hits).toHaveLength(1);
    expect(storage.meta.get('master')).toEqual(MASTER);
  });

  for (const [label, mk] of [
    ['not JSON', () => te.encode('\u0000\u0001 garbage')],
    ['truncated JSON', () => te.encode('{"v":1,"nextChat":1,"chats":{')],
    ['wrong shape', () => te.encode('{"v":1}')],
    ['array instead of object', () => te.encode('[1,2,3]')],
  ] as const) {
    it(`damaged state (${label}) sealed under the right key -> reset, not "failed"`, async () => {
      const storage = new MemoryIndexStorage();
      await seeded(storage);
      const sealer = await testSealer(1);
      storage.meta.set('state', await sealer.seal('state', mk()));
      const h = createHandler(async () => storage);
      const r = await h.init(await keyOf(1));
      expect(r.reset).toBe(true);
      expect(storage.meta.get('master')).toEqual(MASTER);
      expect(storage.chunks.size).toBe(0);
    });
  }

  it('a state blob that does not authenticate (bit flip) also resets', async () => {
    const storage = new MemoryIndexStorage();
    await seeded(storage);
    const st = storage.meta.get('state')!.slice();
    st[st.length - 3]! ^= 0xff;
    storage.meta.set('state', st);
    const r = await createHandler(async () => storage).init(await keyOf(1));
    expect(r.reset).toBe(true);
    expect(storage.meta.get('master')).toEqual(MASTER);
  });

  it('rollback: a state with a lower generation than the last one seen is discarded', async () => {
    const storage = new MemoryIndexStorage();
    const h = await seeded(storage);
    const gen = await h.flush();
    expect(gen).toBeGreaterThanOrEqual(1);
    const ok = await createHandler(async () => storage).init(await keyOf(1), { seenGen: gen });
    expect(ok.reset).toBe(false);
    const rolled = await createHandler(async () => storage).init(await keyOf(1), { seenGen: gen + 5 });
    expect(rolled.reset).toBe(true);
    expect(storage.meta.get('master')).toEqual(MASTER);
  });
});

/** Minimal in-process stand-in for a Web Lock shared by all cores of the same account. */
function mutex() {
  let chain: Promise<unknown> = Promise.resolve();
  const calls = { n: 0 };
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    calls.n++;
    const r = chain.then(fn, fn);
    chain = r.catch(() => undefined);
    return r;
  };
  return { run, calls };
}

describe('multi-tab: two writers over one storage (review 4)', () => {
  it('a stale writer cannot overwrite a newer manifest; the newer data survives', async () => {
    const storage = new MemoryIndexStorage();
    const lock = mutex();
    const mk = async () => {
      const c = new IndexCore({ storage, sealer: await testSealer(), exclusive: lock.run, yieldFn: async () => undefined });
      await c.load();
      return c;
    };
    const a = await mk();
    const b = await mk(); // both opened the same manifest generation
    await a.addDocs([doc('x', 1, 'alpha writer')]);
    await a.flush();
    await b.addDocs([doc('y', 1, 'beta writer')]);
    await expect(b.flush()).rejects.toMatchObject({ code: 'STALE' });
    const c = await mk();
    expect((await c.search(q('alpha '))).hits).toHaveLength(1);
    expect((await c.search(q('beta '))).hits).toHaveLength(0); // the stale flush wrote nothing
    expect(c.generation).toBe(a.generation);
  });

  it('open (incl. orphan cleanup), flush and merge all run inside the lock', async () => {
    const storage = new MemoryIndexStorage();
    const lock = mutex();
    const core = new IndexCore({ storage, sealer: await testSealer(), exclusive: lock.run, compactAt: 2, yieldFn: async () => undefined });
    await core.load();
    expect(lock.calls.n).toBe(1);
    await storage.commit({ putChunks: [{ seg: 77, n: 0, blob: new Uint8Array(30) }] });
    for (let i = 0; i < 2; i++) {
      await core.addDocs([doc('m', i + 1, `w${i} common`)]);
      await core.flush();
    }
    await core.compact();
    expect(lock.calls.n).toBeGreaterThanOrEqual(3);
    // an orphan appearing while another core holds the lock is left alone until the next open under the lock
    expect((await storage.listChunks()).some((c) => c.seg === 77)).toBe(true);
    const c2 = new IndexCore({ storage, sealer: await testSealer(), exclusive: lock.run });
    await c2.load();
    expect((await storage.listChunks()).some((c) => c.seg === 77)).toBe(false);
  });

  it('while one core holds the lock (mid-flush), another core opening waits instead of deleting its chunks', async () => {
    const storage = new MemoryIndexStorage();
    const lock = mutex();
    const a = new IndexCore({ storage, sealer: await testSealer(), exclusive: lock.run, yieldFn: async () => undefined });
    await a.load();
    await a.addDocs([doc('x', 1, 'one two three')]);
    // slow commit: chunks are written but the state is not yet
    const orig = storage.commit.bind(storage);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    storage.commit = async (ops) => {
      await gate;
      return orig(ops);
    };
    const flushing = a.flush();
    const b = new IndexCore({ storage, sealer: await testSealer(), exclusive: lock.run });
    let opened = false;
    const loading = b.load().then(() => (opened = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(opened).toBe(false); // blocked by A's lock
    release();
    await flushing;
    await loading;
    expect((await b.search(q('two '))).hits).toHaveLength(1); // A's segment was NOT collected as an orphan
  });
});

describe('time-sliced compaction (review 3)', () => {
  it('yields repeatedly inside one merge', async () => {
    let yields = 0;
    const { core } = await makeCore({ compactAt: 99, chunkTarget: 4096, sliceMs: 0, yieldFn: async () => void yields++ });
    for (let b = 0; b < 3; b++) {
      await core.addDocs(Array.from({ length: 300 }, (_, i) => doc('m', b * 300 + i + 1, `tok${i} t${b}x${i % 50} common words here`)));
      await core.flush();
    }
    const before = yields;
    await core.compact(true);
    expect(yields - before).toBeGreaterThan(20);
    expect(core.stats().segments).toHaveLength(1);
    expect((await core.search(q('common '), { limit: 1 })).total).toBe(900);
  });
  it('queries are answered while a merge is running', async () => {
    const { core } = await makeCore({ compactAt: 99, chunkTarget: 2048, sliceMs: 0 });
    for (let b = 0; b < 3; b++) {
      await core.addDocs(Array.from({ length: 300 }, (_, i) => doc('m', b * 300 + i + 1, `tok${i} common words`)));
      await core.flush();
    }
    let done = false;
    const merging = core.compact(true).then(() => (done = true));
    let answered = 0;
    while (!done) {
      expect((await core.search(q('common '), { limit: 1 })).total).toBe(900);
      answered++;
      await new Promise((r) => setTimeout(r, 0)); // memory storage resolves in microtasks: let the merge's macrotask yields run
    }
    await merging;
    expect(answered).toBeGreaterThan(1);
  });
});

describe('deleteIdbIndex (review 5)', () => {
  it('waits for a blocking connection and resolves true only when the database is gone', async () => {
    const f = new IDBFactory();
    const db = await new Promise<IDBDatabase>((res) => {
      const r = f.open('chat-search', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('meta');
      r.onsuccess = () => res(r.result); // note: no onversionchange handler -> the delete is blocked
    });
    setTimeout(() => db.close(), 300);
    const t0 = Date.now();
    expect(await deleteIdbIndex(f, 'chat-search', 100)).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect((await f.databases()).map((d) => d.name)).not.toContain('chat-search');
  });
});

describe('logout wipe path (review 5)', () => {
  /** Minimal engine double with the public onWipe hook semantics (hooks run before the engine clears itself, failures swallowed). */
  const fakeEngine = (order: string[]) => {
    const hooks: (() => Promise<void>)[] = [];
    return {
      onWipe: (h: () => Promise<void>) => void hooks.push(h),
      logoutAndWipe: async () => {
        for (const h of hooks) await h().catch(() => undefined);
        order.push('engine');
      },
    };
  };
  it('installWipe: index deleted before the engine wipes, even when the service never started; registered once', async () => {
    const order: string[] = [];
    const engine = fakeEngine(order);
    const deps = { service: () => null, deleteDb: async () => void order.push('db') };
    expect(installWipe(engine, deps)).toBe(true);
    expect(installWipe(engine, deps)).toBe(false);
    await engine.logoutAndWipe();
    expect(order).toEqual(['db', 'engine']);
  });
  it('a failing index wipe still deletes the database and never blocks the logout', async () => {
    const order: string[] = [];
    const engine = fakeEngine(order);
    installWipe(engine, { service: () => ({ wipe: async () => Promise.reject(new Error('x')) }), deleteDb: async () => void order.push('db') });
    await engine.logoutAndWipe();
    expect(order).toEqual(['db', 'engine']);
  });
  it('wipe through the client leaves no chunk and no state', async () => {
    const storage = new MemoryIndexStorage();
    const c = createInlineClient(async () => storage);
    await c.init(await keyOf(1));
    await c.addDocs([doc('a', 1, 'zzz')]);
    await c.flush();
    await c.wipe();
    expect(storage.chunks.size + storage.meta.size).toBe(0);
  });
});
