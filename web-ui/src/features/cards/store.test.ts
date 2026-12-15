import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TodoOpBody } from '../../engine/body';
import { EMPTY, applyRow, type State } from './model';
import { CardStore, DB_NAME, FEATURE, cardsVersion, checkBody, type Sealer } from './store';

const id = '00000000-0000-4000-8000-000000000001';
const op: TodoOpBody = { v: 1, t: 'todo_op', id, from: 'alice', at: 1, h: 1, op: 'check', item: 'a', on: true };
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
const mk = (): CardStore => new CardStore(sl, () => idb);
const withCard = (s: State): State =>
  applyRow(s, { seq: 3, sender: 'alice', device: 'd', ts: 1, body: op }, { id, kind: 'todo', author: 'alice', body: { title: 'secret title', items: [{ id: 'a', text: 'x' }], shared: false } }, 1);
const rawRow = (chat: string): Promise<{ h: Uint8Array } | undefined> =>
  new Promise((resolve, reject) => {
    const r = idb.open(DB_NAME, 1);
    r.onsuccess = () => {
      const g = r.result.transaction('c').objectStore('c').get(chat);
      g.onsuccess = () => resolve(g.result);
      g.onerror = () => reject(g.error);
    };
  });

beforeEach(() => {
  idb = new IDBFactory();
  sl = sealer();
});

describe('CardStore', () => {
  it('uses its own database and feature name', () => {
    expect(DB_NAME).toBe('cards');
    expect(FEATURE).toBe('cards');
  });
  it('unset chat is empty; state persists across a new instance and is per chat', async () => {
    expect(await mk().load('a')).toBe(EMPTY);
    await mk().update('a', withCard);
    expect((await mk().load('a')).cards.get(id)).toMatchObject({ kind: 'todo', touched: 3 });
    expect((await mk().load('b')).cards.size).toBe(0);
  });
  it('is sealed at rest, and a row moved to another chat does not open', async () => {
    await mk().update('a', (s) => ({ ...withCard(s), own: [{ cmid: 'cm', id, body: op }] }));
    const raw = await rawRow('a');
    expect(new TextDecoder().decode(raw!.h)).not.toContain('alice');
    const s = mk();
    await s.update('b', () => ({ ...EMPTY, sentAt: 1 }));
    await new Promise<void>((res) => {
      const r = idb.open(DB_NAME, 1);
      r.onsuccess = () => {
        const t = r.result.transaction('c', 'readwrite');
        t.objectStore('c').put(raw, 'b');
        t.oncomplete = () => res();
      };
    });
    expect((await mk().load('b')).cards.size).toBe(0); // AUTH_FAILED -> empty
  });
  it('update returning null writes nothing; serialises concurrent writers; an empty state deletes the row', async () => {
    const s = mk();
    const v = cardsVersion.value;
    await s.update('a', () => null);
    expect(cardsVersion.value).toBe(v);
    await Promise.all([1, 2, 3, 4, 5].map((n) => s.update('a', (cur) => ({ ...cur, sentAt: cur.sentAt + n }))));
    expect((await s.load('a')).sentAt).toBe(15);
    await s.update('a', () => EMPTY);
    expect(await rawRow('a')).toBeUndefined();
  });
  it('tracks my queued events (memory) and failed ones', async () => {
    const s = mk();
    await s.update('a', (cur) => ({ ...cur, own: [{ cmid: 'cm1', id, body: op }] }));
    expect([...s.pendingCmids('a')!]).toEqual(['cm1']);
    s.setFailed('cm1', true);
    expect(s.isFailed('cm1')).toBe(true);
    await s.update('a', (cur) => ({ ...cur, own: [] }));
    expect(s.pendingCmids('a')).toBeUndefined();
    expect(s.isFailed('cm1')).toBe(false);
  });
  it('forget, sweep and dropAll', async () => {
    const s = mk();
    await s.update('a', withCard);
    await s.update('b', withCard);
    await s.forget('a');
    expect((await s.load('a')).cards.size).toBe(0);
    await s.update('c', withCard);
    expect(await s.sweep(new Set(['b']))).toBe(1);
    expect((await s.load('b')).cards.size).toBe(1);
    await s.dropAll();
    expect((await mk().load('b')).cards.size).toBe(0);
  });
  it('a lock (clearMemory) during a write drops it; reads after a lock still work', async () => {
    const s = mk();
    await s.update('a', withCard);
    const p = s.update('a', (cur) => ({ ...cur, sentAt: 99 }));
    s.clearMemory();
    expect((await p).sentAt).toBe(0);
    expect((await s.load('a')).cards.size).toBe(1);
  });
  it('unreadable state (sealer failing) loads as empty, never throws', async () => {
    await mk().update('a', withCard);
    sl.fail = true;
    expect((await mk().load('a')).cards.size).toBe(0);
  });
  it('stored bodies are re-validated with the receiver decoder', () => {
    expect(checkBody(op)).toEqual(op);
    expect(checkBody({ ...op, item: 'BAD!' })).toBeNull();
    expect(checkBody({ v: 1, t: 'text', text: 'x' })).toBeNull();
    expect(checkBody(null)).toBeNull();
    expect(checkBody('x')).toBeNull();
  });
});
