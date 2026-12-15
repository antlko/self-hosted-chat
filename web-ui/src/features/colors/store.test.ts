import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { ColorStore, DB_NAME, MAX_CHATS, sanitizePrefs, type Sealer } from './store';
import { EMPTY_PREFS, colorPrefs } from './state';

function sealer(key = 9): Sealer {
  const x = (b: Uint8Array): Uint8Array => b.map((v) => v ^ key);
  return {
    async seal(label, plain) {
      const l = new TextEncoder().encode(label);
      const out = new Uint8Array(1 + l.length + plain.length);
      out[0] = l.length;
      out.set(x(l), 1);
      out.set(x(plain), 1 + l.length);
      return out;
    },
    async open(label, blob) {
      const n = blob[0]!;
      if (new TextDecoder().decode(x(blob.subarray(1, 1 + n))) !== label) throw new Error('AUTH_FAILED');
      return x(blob.subarray(1 + n));
    },
  };
}
let idb: IDBFactory;
const mk = (k = 9): ColorStore => new ColorStore(sealer(k), () => idb);
beforeEach(() => {
  idb = new IDBFactory();
  colorPrefs.value = EMPTY_PREFS;
});

describe('ColorStore', () => {
  it('saves per chat and the list colour; a new instance (reload) reads them back', async () => {
    const a = mk();
    await a.setChat('c1', 'rose');
    await a.setList('teal');
    expect(colorPrefs.value).toEqual({ list: 'teal', chats: { c1: 'rose' } });
    colorPrefs.value = EMPTY_PREFS;
    expect(await mk().load()).toEqual({ list: 'teal', chats: { c1: 'rose' } });
    expect(colorPrefs.value.chats.c1).toBe('rose');
  });
  it('is sealed at rest: no id or chat id appears in the stored bytes', async () => {
    await mk().setChat('chat-secret-id', 'violet');
    const db = await new Promise<IDBDatabase>((res) => {
      const r = idb.open(DB_NAME);
      r.onsuccess = () => res(r.result);
    });
    const blob = await new Promise<Uint8Array>((res) => {
      const r = db.transaction('c').objectStore('c').get('prefs');
      r.onsuccess = () => res(r.result as Uint8Array);
    });
    const text = new TextDecoder('latin1').decode(blob);
    expect(text).not.toContain('violet');
    expect(text).not.toContain('chat-secret-id');
  });
  it('an unknown id removes the entry; forget drops a deleted chat; wrong key starts empty', async () => {
    const a = mk();
    await a.setChat('c1', 'rose');
    await a.setChat('c2', 'not-a-colour');
    expect(colorPrefs.value.chats).toEqual({ c1: 'rose' });
    await a.forget('c1');
    expect(colorPrefs.value.chats).toEqual({});
    await a.setChat('c3', 'sky');
    expect(await mk(33).load()).toEqual(EMPTY_PREFS);
  });
  it('clearMemory (lock) empties the signal; dropAll deletes the database', async () => {
    const a = mk();
    await a.setChat('c1', 'rose');
    a.clearMemory();
    expect(colorPrefs.value).toEqual(EMPTY_PREFS);
    await a.dropAll();
    expect((await idb.databases()).map((d) => d.name)).not.toContain(DB_NAME);
  });
  it('sanitizePrefs is strict: junk, unknown ids and oversized maps', () => {
    expect(sanitizePrefs(null)).toEqual(EMPTY_PREFS);
    expect(sanitizePrefs({ list: '<x>', chats: { a: 'ruby', b: 'url(x)', c: 4 } })).toEqual({ list: '', chats: { a: 'ruby' } });
    const many = Object.fromEntries(Array.from({ length: MAX_CHATS + 50 }, (_, i) => [`c${i}`, 'sky']));
    expect(Object.keys(sanitizePrefs({ chats: many }).chats).length).toBe(MAX_CHATS);
  });
});
