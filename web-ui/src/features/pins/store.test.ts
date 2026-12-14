import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY, type State } from './model';
import { DB_NAME, PinStore, pinsVersion, type Sealer } from './store';

const id = '00000000-0000-4000-8000-000000000001';
function sealer(): Sealer & { fail: boolean } {
  const x = (b: Uint8Array): Uint8Array => b.map((v) => v ^ 7);
  const s = {
    fail: false,
    async seal(label: string, plain: Uint8Array) {
      if (s.fail) throw new Error('locked');
      const l = new TextEncoder().encode(label);
      return new Uint8Array([l.length, ...x(l), ...x(plain)]);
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
let idb: IDBFactory;
let sl: ReturnType<typeof sealer>;
const mk = (): PinStore => new PinStore(sl, () => idb);
const withPin = (s: State): State => ({ ...s, entries: new Map([[id, { on: true, from: 'bob', tseq: 4, by: 'amy', rowSeq: 9, lastAt: new Map([['amy', 1]]) }]]) });
const rawRow = (chat: string): Promise<{ h: Uint8Array } | undefined> =>
  new Promise((resolve, reject) => {
    const r = idb.open(DB_NAME, 1);
    r.onsuccess = () => {
      const g = r.result.transaction('p').objectStore('p').get(chat);
      g.onsuccess = () => resolve(g.result);
      g.onerror = () => reject(g.error);
    };
  });

beforeEach(() => {
  idb = new IDBFactory();
  sl = sealer();
});

describe('PinStore', () => {
  it('unset chat is empty; state persists across a new instance and is per chat', async () => {
    expect(await mk().load('a')).toBe(EMPTY);
    await mk().update('a', withPin);
    expect((await mk().load('a')).entries.get(id)).toMatchObject({ on: true, tseq: 4 });
    expect((await mk().load('b')).entries.size).toBe(0);
  });
  it('is sealed at rest, and a row moved to another chat does not open', async () => {
    await mk().update('a', withPin);
    const raw = await rawRow('a');
    expect(new TextDecoder().decode(raw!.h)).not.toContain('bob');
    const s = mk();
    await s.update('b', () => ({ ...EMPTY, sentAt: 1 }));
    await new Promise<void>((res) => {
      const r = idb.open(DB_NAME, 1);
      r.onsuccess = () => {
        const t = r.result.transaction('p', 'readwrite');
        t.objectStore('p').put(raw, 'b');
        t.oncomplete = () => res();
      };
    });
    expect((await mk().load('b')).entries.size).toBe(0); // AUTH_FAILED -> empty
  });
  it('update returning null writes nothing; serialises concurrent writers', async () => {
    const s = mk();
    const v = pinsVersion.value;
    await s.update('a', () => null);
    expect(pinsVersion.value).toBe(v);
    await Promise.all([1, 2, 3, 4, 5].map((n) => s.update('a', (cur) => ({ ...cur, sentAt: cur.sentAt + n }))));
    expect((await s.load('a')).sentAt).toBe(15);
  });
  it('forget, sweep and dropAll', async () => {
    const s = mk();
    await s.update('a', withPin);
    await s.update('b', withPin);
    await s.forget('a');
    expect((await s.load('a')).entries.size).toBe(0);
    await s.update('c', withPin);
    expect(await s.sweep(new Set(['b']))).toBe(1);
    expect((await s.load('b')).entries.size).toBe(1);
    await s.dropAll();
    expect((await mk().load('b')).entries.size).toBe(0);
  });
  it('a lock (clearMemory) during a write drops it; reads after a lock still work', async () => {
    const s = mk();
    await s.update('a', withPin);
    const p = s.update('a', (cur) => ({ ...cur, sentAt: 99 }));
    s.clearMemory();
    expect((await p).sentAt).toBe(0);
    expect((await s.load('a')).entries.size).toBe(1);
  });
  it('unreadable state (sealer failing) loads as empty, never throws', async () => {
    await mk().update('a', withPin);
    sl.fail = true;
    expect((await mk().load('a')).entries.size).toBe(0);
  });
});
