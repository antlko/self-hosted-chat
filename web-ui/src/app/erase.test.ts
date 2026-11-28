// @vitest-environment node
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { dumpIdb, leaks } from '../engine/atrest.test-util';
import { Engine } from '../engine/engine';
import { FakeBackend } from '../engine/fake-backend.test-util';
import { openIdbStore } from '../store/idb';
import { TOMBSTONE_DB, WIPE_KEY, type WipeEnv, isWipePending, markWipePending, wipeLocalData } from './erase';

vi.mock('./state', () => ({ engine: {} }));
vi.setConfig({ testTimeout: 30_000 });

const MARKERS = ['MARKER-TEXT-9921', 'MARKER-NAME-9921', 'MARKER-GROUP-9921', 'MARKER-INDEX-9921', 'MARKER-KV-9921'];

class MemStorage {
  private m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  clear(): void {
    this.m.clear();
  }
}

async function putRecord(factory: IDBFactory, name: string, value: unknown): Promise<void> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('s');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  await new Promise<void>((res, rej) => {
    const tx = db.transaction('s', 'readwrite');
    tx.objectStore('s').put(value, 'k');
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
  db.close();
}

async function setup(factory: IDBFactory, be: FakeBackend, net = { offline: false }) {
  const store = await openIdbStore('chat', factory, IDBKeyRange);
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: ((...a: Parameters<typeof be.fetch>) => (net.offline ? Promise.reject(new TypeError('offline')) : be.fetch(...a))) as typeof be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000, ackDebounceMs: 5 });
  await e.onboard({ setupToken: 't', displayName: 'MARKER-NAME-9921' });
  const chatId = await e.createChat('group', 'MARKER-GROUP-9921');
  await e.start();
  for (let i = 0; i < 500 && e.connectionState !== 'connected'; i++) await new Promise((r) => setTimeout(r, 10));
  await e.sendText(chatId, 'MARKER-TEXT-9921');
  await putRecord(factory, 'hw', 7); // high-water marks
  await putRecord(factory, 'chat-search', 'MARKER-INDEX-9921');
  await putRecord(factory, 'chat-pwa', 'MARKER-KV-9921');
  return e;
}

function makeEnv(factory: IDBFactory) {
  const ls = new MemStorage();
  const ss = new MemStorage();
  ls.setItem('theme', 'dark');
  ls.setItem('search-gen:u1', '4');
  ss.setItem('x', 'y');
  const cacheNames = new Set(['shell-v1', 'runtime-v1']);
  const unregistered: string[] = [];
  let unsubscribed = 0;
  let media = 0;
  const doc = { title: '(3) Chat' };
  const env: WipeEnv = {
    idb: factory,
    ls: ls as unknown as Storage,
    ss: ss as unknown as Storage,
    caches: { keys: async () => [...cacheNames], delete: async (k: string) => cacheNames.delete(k) },
    registrations: async () => [{ unregister: async () => (unregistered.push('r'), true), pushManager: { getSubscription: async () => ({ unsubscribe: async () => (unsubscribed++, true) }) } }],
    clearMedia: () => void media++,
    doc,
    blockedMs: 50,
  };
  return { env, ls, ss, cacheNames, unregistered, doc, counts: () => ({ unsubscribed, media }) };
}

describe('Erase this device (local part)', () => {
  it('after logoutAndWipe + wipeLocalData no database, key, cache or registration is left (and the data was there before)', async () => {
    const factory = new IDBFactory();
    const be = new FakeBackend();
    const e = await setup(factory, be);
    const t = makeEnv(factory);
    await markWipePending(t.env);

    // sanity: before the wipe the scan finds our plaintext markers in the non-engine databases, and databases exist
    const before = (await factory.databases()).map((d) => d.name).sort();
    expect(before).toEqual(['chat', 'chat-pwa', 'chat-search', 'hw', TOMBSTONE_DB]);
    expect(leaks(await dumpIdb(factory, 'chat-search'), 'MARKER-INDEX-9921')).toBe(true);

    await e.logoutAndWipe();
    expect(await wipeLocalData(t.env)).toBe(true);

    expect(await factory.databases()).toEqual([]);
    expect(t.ls.length).toBe(0);
    expect(t.ss.length).toBe(0);
    expect(t.cacheNames.size).toBe(0);
    expect(t.unregistered).toHaveLength(1);
    expect(t.counts()).toEqual({ unsubscribed: 1, media: 1 });
    expect(t.doc.title).toBe('Chat');
    expect(await isWipePending(t.env)).toBe(false);
    // nothing the scan knows about survives anywhere (all databases are gone, so a re-open sees empty stores)
    for (const name of ['chat', 'hw', 'chat-search', 'chat-pwa']) {
      for (const m of MARKERS) expect(leaks(await dumpIdb(factory, name).catch(() => []), m), `${m} in ${name}`).toBe(false);
    }
  });

  it('offline: the server revoke fails silently and the local wipe still happens', async () => {
    const factory = new IDBFactory();
    const be = new FakeBackend();
    const net = { offline: false };
    const e = await setup(factory, be, net);
    net.offline = true;
    await e.logoutAndWipe();
    const t = makeEnv(factory);
    expect(await wipeLocalData(t.env)).toBe(true);
    expect(await factory.databases()).toEqual([]);
  });

  it('is crash safe: a blocked database keeps the markers, the next run finishes, and the wipe is idempotent', async () => {
    const factory = new IDBFactory();
    await putRecord(factory, 'chat-search', 'MARKER-INDEX-9921');
    const t = makeEnv(factory);
    await markWipePending(t.env);
    expect(t.ls.getItem(WIPE_KEY)).toBe('1');
    // a connection that refuses to close (stands in for a tab that died mid-way / a stuck worker)
    const holder = await new Promise<IDBDatabase>((res) => {
      const r = factory.open('chat-search', 1);
      r.onsuccess = () => res(r.result);
    });
    expect(await wipeLocalData(t.env)).toBe(false);
    expect(t.ls.getItem(WIPE_KEY)).toBe('1'); // still pending: the next launch finishes it
    expect(await isWipePending(t.env)).toBe(true);
    // marker only in IndexedDB (localStorage lost): still detected
    t.ls.removeItem(WIPE_KEY);
    expect(await isWipePending(t.env)).toBe(true);
    holder.close();
    expect(await wipeLocalData(t.env)).toBe(true);
    expect(await wipeLocalData(t.env)).toBe(true); // idempotent
    expect(await isWipePending(t.env)).toBe(false);
    expect(await factory.databases()).toEqual([]);
    expect(t.ls.length).toBe(0);
  });
});
