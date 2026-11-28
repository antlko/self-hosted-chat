// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { IdbHighWater, LocalStorageHighWater, MemoryHighWater, defaultHighWater } from './highwater';
import { MemoryLocks } from './locks';
import type { EngineOptions, HighWaterStore } from './types';

vi.setConfig({ testTimeout: 30_000 }); // CPU-heavy tests run in parallel workers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

/** An engine on a shared store/backend; `restart()` = stop + new Engine from the persisted store with the given high-water store. */
async function boot(hw: HighWaterStore, extra: Partial<EngineOptions> = {}) {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const mk = (h: HighWaterStore) => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, ackDebounceMs: 5, locks: new MemoryLocks(), highWater: h, ...extra });
  const e = await mk(hw);
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(30);
  const reasons = (x: Engine, sink: string[]) => x.events.on('rotation', (p) => sink.push(p.reason));
  return { be, store, e, chatId, mk, reasons };
}

describe('high-water store implementations', () => {
  it('IndexedDB mark is monotonic and lives in its own database', async () => {
    const f = new IDBFactory();
    const h = new IdbHighWater(f, 'hw');
    expect(await h.get('c:1')).toBeUndefined();
    await h.set('c:1', 5);
    await h.set('c:1', 3); // never lowers
    expect(await h.get('c:1')).toBe(5);
    await expect(new IdbHighWater(f, 'hw').get('c:1')).resolves.toBe(5); // durable across instances
    const dbs = await f.databases();
    expect(dbs.map((d) => d.name)).toEqual(['hw']);
  });

  it('defaults: memory (non-durable) when neither IndexedDB nor localStorage exists', () => {
    expect(defaultHighWater()).toBeInstanceOf(MemoryHighWater);
    expect(defaultHighWater().durable).toBe(false);
  });
});

describe('fail-closed when the mark is unavailable', () => {
  it('control: a durable mark that survives the restart means NO extra rotation', async () => {
    const hw = new MemoryHighWater();
    const { e, chatId, mk, reasons } = await boot(hw);
    await e.sendText(chatId, 'one');
    await e.stop();
    const e2 = await mk(hw);
    const got: string[] = [];
    reasons(e2, got);
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    await sleep(30);
    await e2.sendText(chatId, 'two');
    expect(got).toEqual([]);
    await e2.stop();
  });

  it('no durable mark after a restart (e.g. localStorage missing in a Worker): the chain is rotated before the first seal', async () => {
    const { e, chatId, mk, reasons } = await boot(new MemoryHighWater());
    await e.sendText(chatId, 'one');
    const skId = (await e.internals.ctx.keys.loadSender(chatId))!.chain.skId;
    await e.stop();
    const e2 = await mk(new MemoryHighWater()); // fresh, empty: nothing verifiable
    const got: string[] = [];
    reasons(e2, got);
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    await sleep(30);
    await e2.sendText(chatId, 'two');
    expect(got).toEqual(['unverifiable']);
    expect(e2.internals.ctx.keys.senders.get(chatId)!.chain.skId).not.toBe(skId);
    await e2.stop();
  });

  it('a throwing get is treated as "no verifiable mark": rotate + warning, sending still works', async () => {
    const broken: HighWaterStore = {
      get: () => {
        throw new Error('storage blocked');
      },
      set: () => undefined,
    };
    const { e, chatId, mk, reasons } = await boot(new MemoryHighWater());
    await e.sendText(chatId, 'one');
    await e.stop();
    const e2 = await mk(broken);
    const got: string[] = [];
    const warnings: string[] = [];
    reasons(e2, got);
    e2.events.on('error', (p) => warnings.push(p.code));
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    await sleep(30);
    await expect(e2.sendText(chatId, 'two')).resolves.toBeTypeOf('string');
    expect(got).toEqual(['unverifiable']);
    expect(warnings).toContain('HIGHWATER_UNAVAILABLE');
    await e2.stop();
  });

  it('a throwing setItem never makes sending fail: warning now, rotation after the next restart', async () => {
    const ls = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError');
      },
    };
    const hw = new LocalStorageHighWater(ls);
    const { e, chatId, mk, reasons } = await boot(hw);
    const warnings: string[] = [];
    e.events.on('error', (p) => warnings.push(p.code));
    for (let i = 0; i < 3; i++) await expect(e.sendText(chatId, `m${i}`)).resolves.toBeTypeOf('string'); // keeps working
    expect(warnings).toEqual(['HIGHWATER_WRITE_FAILED']); // reported once
    await until('all three stored', async () => (await e.loadLatest(chatId, 10)).messages.length === 3);
    await e.stop();
    const e2 = await mk(hw); // mark was never persisted: nothing verifiable
    const got: string[] = [];
    reasons(e2, got);
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    await sleep(30);
    await e2.sendText(chatId, 'after-restart');
    expect(got).toEqual(['unverifiable']);
    await e2.stop();
  });

  it('IndexedDB-backed mark: survives the restart (no rotation) and a restored main store is still caught (rollback)', async () => {
    const hw = new IdbHighWater(new IDBFactory());
    const { e, chatId, store, mk, reasons, be } = await boot(hw);
    const backup = (store as MemoryStore).snapshot();
    for (let i = 0; i < 3; i++) await e.sendText(chatId, `m${i}`);
    await e.stop();
    // restart on the live store: mark verifies, no rotation
    const e2 = await mk(hw);
    const got2: string[] = [];
    reasons(e2, got2);
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    await sleep(30);
    await e2.sendText(chatId, 'normal');
    expect(got2).toEqual([]);
    await e2.stop();
    // restore the OLD store content: the separate mark is ahead of the restored chain -> 'rollback' before sealing
    const e3 = await Engine.create({ store: MemoryStore.fromSnapshot(backup), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, locks: new MemoryLocks(), highWater: hw });
    const got3: string[] = [];
    reasons(e3, got3);
    await e3.sendText(chatId, 'offline-after-restore'); // not started: offline
    expect(got3).toEqual(['rollback']);
  });
});
