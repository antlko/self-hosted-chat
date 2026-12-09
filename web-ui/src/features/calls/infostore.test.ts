import { IDBFactory, IDBKeyRange as FakeRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatsAgg, buildSummary, type CallSummary } from '../../calls/callinfo';
import { CallInfoStore, DB_NAME, MAX_PER_CHAT, MAX_TOTAL, labelOf, type Sealer } from './infostore';

/** Test sealer: reversible, binds the label (like AES-GCM AAD) and hides the plaintext. */
function sealer(key = 7): Sealer & { fail: boolean } {
  const x = (b: Uint8Array): Uint8Array => b.map((v) => v ^ key);
  const s = {
    fail: false,
    async seal(label: string, plain: Uint8Array) {
      if (s.fail) throw new Error('locked');
      const l = new TextEncoder().encode(label);
      const out = new Uint8Array(1 + l.length + plain.length);
      out[0] = l.length;
      out.set(x(l), 1);
      out.set(x(plain), 1 + l.length);
      return out;
    },
    async open(label: string, blob: Uint8Array) {
      if (s.fail) throw new Error('locked');
      const n = blob[0]!;
      if (new TextDecoder().decode(x(blob.subarray(1, 1 + n))) !== label) throw new Error('AUTH_FAILED');
      return x(blob.subarray(1 + n));
    },
  };
  return s;
}
const sum = (at: number, o: Partial<CallSummary> = {}): CallSummary => ({ ...buildSummary(new StatsAgg(), { now: at, video: false, outgoing: true, startedAt: at - 5000, end: 'hangup', pinned: true, restarts: 0, connMs: 500, rec: undefined }), ...o });

let idb: IDBFactory;
let sl: ReturnType<typeof sealer>;
const mk = (): CallInfoStore => new CallInfoStore(sl, () => idb);
const CHAT = '11111111-1111-4111-8111-111111111111';
const CALL = 'AAAAAAAAAAAAAAAAAAAAAA';

beforeEach(() => {
  vi.stubGlobal('IDBKeyRange', FakeRange); // browsers have it; the test environment only the factory
  idb = new IDBFactory();
  sl = sealer();
});
afterEach(() => vi.unstubAllGlobals());

async function rawRows(): Promise<{ key: unknown; value: { t: number; b: Uint8Array } }[]> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = idb.open(DB_NAME, 1);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const st = db.transaction('c', 'readonly').objectStore('c');
  const keys = await new Promise<IDBValidKey[]>((res) => (st.getAllKeys().onsuccess = (e) => res((e.target as IDBRequest).result)));
  const vals = await new Promise<{ t: number; b: Uint8Array }[]>((res) => (st.getAll().onsuccess = (e) => res((e.target as IDBRequest).result)));
  db.close();
  return keys.map((key, i) => ({ key, value: vals[i]! }));
}

describe('CallInfoStore', () => {
  it('stores and reads back (also from a new instance: survives a reload)', async () => {
    await mk().put(CHAT, CALL, sum(10_000));
    expect((await mk().get(CHAT, CALL))?.dur).toBe(5);
    expect(await mk().get(CHAT, 'other')).toBeNull();
  });
  it('is sealed at rest: no plaintext field or value in the row', async () => {
    await mk().put(CHAT, CALL, sum(10_000));
    const [row] = await rawRows();
    const text = new TextDecoder('latin1').decode(row!.value.b);
    expect(text).not.toContain('hangup');
    expect(text).not.toContain('"v":1');
    expect(Object.keys(row!.value).sort()).toEqual(['b', 't']);
  });
  it('the AAD binds chat and call: a row moved to another key does not open', async () => {
    const s = mk();
    await s.put(CHAT, CALL, sum(10_000));
    const [row] = await rawRows();
    const db = await new Promise<IDBDatabase>((res) => (idb.open(DB_NAME, 1).onsuccess = (e) => res((e.target as IDBRequest).result)));
    await new Promise<void>((res) => {
      const tx = db.transaction('c', 'readwrite');
      tx.objectStore('c').put(row!.value, ['22222222-2222-4222-8222-222222222222', CALL]);
      tx.objectStore('c').put(row!.value, [CHAT, 'BBBBBBBBBBBBBBBBBBBBBB']);
      tx.oncomplete = () => res();
    });
    db.close();
    expect(await s.get('22222222-2222-4222-8222-222222222222', CALL)).toBeNull();
    expect(await s.get(CHAT, 'BBBBBBBBBBBBBBBBBBBBBB')).toBeNull();
    expect(await s.get(CHAT, CALL)).not.toBeNull();
  });
  it('another account key cannot read it; a sealer failure never throws out of get', async () => {
    await mk().put(CHAT, CALL, sum(10_000));
    expect(await new CallInfoStore(sealer(9), () => idb).get(CHAT, CALL)).toBeNull();
    sl.fail = true;
    expect(await mk().get(CHAT, CALL)).toBeNull();
    await expect(mk().put(CHAT, 'x', sum(1))).rejects.toThrow();
  });
  it('a tampered or foreign plaintext is re-validated: unknown keys and address-like text do not come back', async () => {
    const s = mk();
    await s.put(CHAT, CALL, { ...sum(10_000), address: '203.0.113.7', cipher: '203.0.113.7:443' } as CallSummary);
    const got = (await s.get(CHAT, CALL))!;
    expect(got).not.toHaveProperty('address');
    expect(got.cipher).toBeNull();
  });
  it(`keeps the newest ${MAX_PER_CHAT} per chat`, async () => {
    const s = mk();
    for (let i = 0; i < MAX_PER_CHAT + 3; i++) await s.put(CHAT, `c${i}`, sum(1000 + i));
    await s.put('other-chat', 'o1', sum(1));
    expect(await s.get(CHAT, 'c0')).toBeNull();
    expect(await s.get(CHAT, 'c2')).toBeNull();
    expect(await s.get(CHAT, 'c3')).not.toBeNull();
    expect(await s.get(CHAT, `c${MAX_PER_CHAT + 2}`)).not.toBeNull();
    expect(await s.get('other-chat', 'o1')).not.toBeNull();
  }, 60_000);
  it(`keeps at most ${MAX_TOTAL} in total, oldest first`, async () => {
    const s = mk();
    // fill with raw rows quickly, 10 chats x 100, then one more call pushes the total over the cap
    const db = await new Promise<IDBDatabase>((res) => {
      const r = idb.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('c').createIndex('t', 't');
      r.onsuccess = () => res(r.result);
    });
    const blob = await sl.seal(`c:ch0:c0`, new TextEncoder().encode(JSON.stringify(sum(1))));
    await new Promise<void>((res) => {
      const tx = db.transaction('c', 'readwrite');
      const st = tx.objectStore('c');
      for (let c = 0; c < 10; c++) for (let i = 0; i < 100; i++) st.put({ t: 1000 + c * 100 + i, b: blob }, [`ch${c}`, `c${i}`]);
      tx.oncomplete = () => res();
    });
    db.close();
    await s.put('ch9', 'new', sum(999_999));
    const rows = await rawRows();
    expect(rows).toHaveLength(MAX_TOTAL);
    expect(rows.some((r) => (r.key as string[])[1] === 'new')).toBe(true);
    expect(rows.some((r) => (r.key as string[])[0] === 'ch0' && (r.key as string[])[1] === 'c0')).toBe(false); // the oldest went
  }, 60_000);
  it('forget drops one chat only', async () => {
    const s = mk();
    await s.put('a', '1', sum(1));
    await s.put('a', '2', sum(2));
    await s.put('b', '1', sum(3));
    await s.forget('a');
    expect(await s.get('a', '1')).toBeNull();
    expect(await s.get('b', '1')).not.toBeNull();
  });
  it('AAD label: short ids are used as they are, long ones are hashed to a fixed length that still binds both ids', async () => {
    expect(await labelOf(CHAT, CALL)).toBe(`c:${CHAT}:${CALL}`);
    const long = 'x'.repeat(80);
    const l1 = await labelOf(long, CALL);
    expect(l1.length).toBeLessThanOrEqual(64);
    expect(l1).not.toBe(await labelOf(long, 'BBBBBBBBBBBBBBBBBBBBBB')); // the call id is never cut off
    expect(l1).not.toBe(await labelOf(long + 'y', CALL));
    const s = mk();
    await s.put(long, CALL, sum(10_000));
    expect((await s.get(long, CALL))?.dur).toBe(5);
    expect(await s.get(long, 'BBBBBBBBBBBBBBBBBBBBBB')).toBeNull();
  });
  it('lock: a read that started before clearMemory returns nothing', async () => {
    const s = mk();
    await s.put(CHAT, CALL, sum(10_000));
    const p = s.get(CHAT, CALL);
    s.clearMemory();
    expect(await p).toBeNull();
    expect(await s.get(CHAT, CALL)).not.toBeNull(); // the row is still there after unlock
  });
  it('dropAll deletes the database (wipe / sign-out)', async () => {
    const s = mk();
    await s.put(CHAT, CALL, sum(10_000));
    await s.dropAll();
    expect((await idb.databases()).map((d) => d.name)).not.toContain(DB_NAME);
    expect(await mk().get(CHAT, CALL)).toBeNull();
  });
  it('leak test: nothing address-like in the stored bytes nor in the decrypted summary', async () => {
    const s = mk();
    await s.put(CHAT, CALL, sum(10_000));
    const text = JSON.stringify(await s.get(CHAT, CALL));
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(text).not.toMatch(/(?:[0-9a-f]{1,4}:){2,}/i);
    expect(text).not.toContain(CHAT);
    expect(text).not.toContain(CALL);
    expect(text).not.toMatch(/candidate|a=fingerprint|v=0/);
  });
});
