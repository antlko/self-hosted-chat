import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NONE, type Wallpaper } from './model';
import { DB_NAME, WallpaperStore, wallpaperVersion, type Sealer } from './store';

/** Test sealer: reversible, binds the label (like AES-GCM AAD) and hides the plaintext. */
function sealer(key = 7): Sealer & { fail: boolean } {
  const x = (b: Uint8Array): Uint8Array => b.map((v) => v ^ key);
  const s = {
    fail: false,
    async seal(label: string, plain: Uint8Array) {
      if (s.fail) throw new Error('locked');
      const l = new TextEncoder().encode(label);
      const body = x(plain);
      const out = new Uint8Array(1 + l.length + body.length);
      out[0] = l.length;
      out.set(x(l), 1);
      out.set(body, 1 + l.length);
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
const sky: Wallpaper = { kind: 'preset', id: 'sky', blur: 30, dim: 20, pattern: true };
const photo: Wallpaper = { kind: 'photo', id: '', blur: 10, dim: 0, pattern: false };
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);

let idb: IDBFactory;
let sl: ReturnType<typeof sealer>;
const mk = (): WallpaperStore => new WallpaperStore(sl, () => idb);

beforeEach(() => {
  idb = new IDBFactory();
  sl = sealer();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x' + Math.random()), revokeObjectURL: vi.fn() }));
});
afterEach(() => vi.unstubAllGlobals());

describe('WallpaperStore', () => {
  it('unset chat is none', async () => {
    expect((await mk().load('a')).wp).toEqual(NONE);
  });
  it('persists across a new store instance (reload)', async () => {
    await mk().save('a', sky);
    const l = await mk().load('a');
    expect(l.wp).toEqual(sky);
  });
  it('is per chat: another chat is unaffected', async () => {
    const s = mk();
    await s.save('a', sky);
    expect((await s.load('b')).wp.kind).toBe('none');
    await s.save('b', { ...sky, id: 'mint' });
    expect((await s.load('a')).wp.id).toBe('sky');
    await s.forget('a');
    expect((await s.load('a')).wp.kind).toBe('none');
    expect((await s.load('b')).wp.id).toBe('mint');
  });
  it('photo: bytes kept, settings changes keep them, a preset discards them', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    expect((await mk().load('a')).url).toMatch(/^blob:/);
    await s.save('a', { ...photo, blur: 60 }); // no new bytes
    const l = await mk().load('a');
    expect(l.wp).toMatchObject({ kind: 'photo', blur: 60 });
    expect(l.url).toBeDefined();
    await expect(mk().save('z', photo)).rejects.toThrow(); // photo kind without bytes
    await s.save('a', sky);
    expect((await mk().load('a')).url).toBeUndefined();
    const raw = await rawRow('a');
    expect(raw.p).toBeUndefined();
  });
  it('is sealed at rest: no plaintext in the row, and a row moved to another chat does not open', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    const raw = await rawRow('a');
    expect(new TextDecoder().decode(raw.s)).not.toContain('preset');
    expect(new TextDecoder().decode(raw.s)).not.toContain('kind');
    await put('b', raw);
    expect((await mk().load('b')).wp.kind).toBe('none'); // AAD mismatch -> none, never someone else's picture
  });
  it('locked / unreadable: none, never throws', async () => {
    await mk().save('a', sky);
    sl.fail = true;
    expect((await mk().load('a')).wp.kind).toBe('none');
    sl.fail = false;
    expect((await mk().load('a')).wp.kind).toBe('preset'); // after unlock it is back
  });
  it('sweep removes the wallpapers of chats that are gone', async () => {
    const s = mk();
    for (const c of ['a', 'b', 'c']) await s.save(c, sky);
    expect(await s.sweep(new Set(['b']))).toBe(2);
    expect((await mk().load('b')).wp.kind).toBe('preset');
    expect((await mk().load('a')).wp.kind).toBe('none');
  });
  it('dropAll (sign-out / erase) deletes the database', async () => {
    const s = mk();
    await s.save('a', sky);
    await s.dropAll();
    expect((await idb.databases()).some((d) => d.name === DB_NAME)).toBe(false);
    expect((await mk().load('a')).wp.kind).toBe('none');
  });
  it('clearMemory (lock) revokes object URLs and drops decrypted state', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    await s.load('a');
    s.clearMemory();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });
  it('a read that finishes after clearMemory (lock mid-load) creates no object URL', async () => {
    await mk().save('a', photo, JPEG);
    const s = mk();
    vi.mocked(URL.createObjectURL).mockClear();
    const p = s.load('a');
    s.clearMemory(); // the lock arrives while the row is being read / opened
    expect((await p).url).toBeUndefined();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect((await s.load('a')).url).toBeDefined(); // after the unlock it loads normally
  });
  it('changes bump the version signal', async () => {
    const v = wallpaperVersion.value;
    await mk().save('a', sky);
    expect(wallpaperVersion.value).toBeGreaterThan(v);
  });
  it('never touches the network', async () => {
    const f = vi.fn();
    const ws = vi.fn();
    vi.stubGlobal('fetch', f);
    vi.stubGlobal('WebSocket', ws);
    vi.stubGlobal('XMLHttpRequest', ws);
    const nav = vi.fn(() => true);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { sendBeacon: nav }));
    const s = mk();
    await s.save('a', photo, JPEG);
    await s.load('a');
    await s.sweep(new Set());
    await s.dropAll();
    expect(f).not.toHaveBeenCalled();
    expect(ws).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalled();
  });
});

function rawRow(key: string): Promise<{ s: Uint8Array; p?: Uint8Array }> {
  return new Promise((res, rej) => {
    const r = idb.open(DB_NAME, 1);
    r.onsuccess = () => {
      const g = r.result.transaction('w').objectStore('w').get(key);
      g.onsuccess = () => res(g.result);
      g.onerror = () => rej(g.error);
    };
  });
}
function put(key: string, row: unknown): Promise<void> {
  return new Promise((res, rej) => {
    const r = idb.open(DB_NAME, 1);
    r.onsuccess = () => {
      const t = r.result.transaction('w', 'readwrite');
      t.objectStore('w').put(row, key);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    };
  });
}
