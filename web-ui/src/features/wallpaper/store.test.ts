import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEDIA_ID, fakeJpeg, refOf } from './jpeg.testutil';
import { NONE, type Wallpaper } from './model';
import { DB_NAME, EMPTY_SHARED, WallpaperStore, wallpaperVersion, type Sealer, type Shared } from './store';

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
    expect(new TextDecoder().decode(raw.s!)).not.toContain('preset');
    expect(new TextDecoder().decode(raw.s!)).not.toContain('kind');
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

const mint: Wallpaper = { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true };
const shared = (o: Partial<Shared> = {}): Shared => ({ ...EMPTY_SHARED, wp: mint, seq: 5, upTo: 5, lastAt: { peer: 111 }, ...o });
const set = (h: Shared, clearLocal = false) => () => ({ h, clearLocal });

describe('WallpaperStore: shared slot, local override (ADR-007)', () => {
  it('migration: a pre-ADR row {s, p} has no `h`, loads as a LOCAL override and is never reported as shared', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    const raw = await rawRow('a');
    expect(raw.h).toBeUndefined();
    const l = await mk().load('a');
    expect(l).toMatchObject({ source: 'local', wp: { kind: 'photo' } });
    expect(l.pending).toBeUndefined();
    expect((await mk().getShared('a')).seq).toBe(-1);
  });
  it('a row with only `h` (no `s`) reads fine; getShared of an unknown chat is empty', async () => {
    const s = mk();
    await s.updateShared('a', set(shared()));
    const raw = await rawRow('a');
    expect(raw.s).toBeUndefined();
    expect(await mk().load('a')).toMatchObject({ source: 'shared', wp: { id: 'mint' } });
    expect(await s.getShared('zzz')).toEqual(EMPTY_SHARED);
    expect((await s.load('zzz')).source).toBe('none');
  });
  it('effective value: local override, else pending, else shared, else none', async () => {
    const s = mk();
    expect((await s.load('a')).source).toBe('none');
    await s.updateShared('a', set(shared()));
    expect((await s.load('a')).source).toBe('shared');
    await s.updateShared('a', (h) => ({ h: { ...h, pending: { wp: { ...sky }, at: 9, cmid: 'm1' } } }));
    expect(await s.load('a')).toMatchObject({ source: 'pending', wp: { id: 'sky' }, pending: { cmid: 'm1', failed: false } });
    await s.save('a', { ...sky, id: 'dusk' });
    expect(await s.load('a')).toMatchObject({ source: 'local', wp: { id: 'dusk' }, pending: { cmid: 'm1' } });
    s.setFailed('a', true);
    expect((await s.load('a')).pending).toEqual({ cmid: 'm1', failed: true });
    await s.clearLocal('a');
    expect(await s.load('a')).toMatchObject({ source: 'pending', pending: { failed: true } });
  });
  it('accepting a newer shared row clears the local override AND deletes its photo', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    const url = (await s.load('a')).url!;
    await s.updateShared('a', set(shared(), true));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    const raw = await rawRow('a');
    expect(raw.s).toBeUndefined();
    expect(raw.p).toBeUndefined();
    expect(raw.h).toBeDefined();
    expect(await mk().load('a')).toMatchObject({ source: 'shared', wp: { id: 'mint' } });
  });
  it('a change that does not clear keeps the override; fn returning null writes nothing', async () => {
    const s = mk();
    await s.save('a', sky);
    const v = wallpaperVersion.value;
    await s.updateShared('a', () => null);
    expect(wallpaperVersion.value).toBe(v);
    await s.updateShared('a', (h) => ({ h: { ...h, upTo: 9 } }));
    expect(await s.load('a')).toMatchObject({ source: 'local', wp: { id: 'sky' } });
    expect((await s.getShared('a')).upTo).toBe(9);
  });
  it('save(none) / clearLocal clear only the override; forget drops everything', async () => {
    const s = mk();
    await s.save('a', photo, JPEG);
    await s.updateShared('a', (h) => ({ h: { ...shared(), upTo: h.upTo } }));
    await s.save('a', NONE);
    expect(await rawRow('a')).toMatchObject({ h: expect.anything() });
    expect((await rawRow('a')).s).toBeUndefined();
    expect((await rawRow('a')).p).toBeUndefined();
    expect((await s.load('a')).source).toBe('shared');
    await s.clearLocal('a'); // nothing to clear: harmless
    expect((await s.getShared('a')).seq).toBe(5);
    await s.forget('a');
    expect(await rawRow('a')).toBeUndefined();
    expect((await s.load('a')).source).toBe('none');
  });
  it('a local save keeps the shared slot', async () => {
    const s = mk();
    await s.updateShared('a', set(shared({ sentAt: 42 })));
    await s.save('a', sky);
    expect(await s.getShared('a')).toMatchObject({ seq: 5, sentAt: 42, lastAt: { peer: 111 } });
  });
  it('the shared slot is sealed at rest (label h:<chat>): no plaintext, and it does not open under another chat', async () => {
    const s = mk();
    await s.updateShared('a', set(shared({ pending: { wp: sky, at: 1, cmid: 'cm-secret' } })));
    const raw = await rawRow('a');
    const text = new TextDecoder().decode(raw.h!);
    for (const w of ['mint', 'sky', 'cm-secret', 'lastAt', 'peer']) expect(text).not.toContain(w);
    expect(text).not.toMatch(/"|\{|preset|kind/); // opaque bytes, no readable JSON
    await put('b', { h: raw.h });
    expect(await mk().getShared('b')).toEqual(EMPTY_SHARED);
    expect((await mk().load('b')).source).toBe('none');
    // slot and local parts are bound to their own labels: `h` cannot be passed off as `s`
    await put('c', { s: raw.h });
    expect((await mk().load('c')).wp.kind).toBe('none');
  });
  it('a damaged slot in storage is repaired by sanitising (hostile ids, numbers)', async () => {
    const x = (b: Uint8Array): Uint8Array => b.map((v) => v ^ 7);
    const label = new TextEncoder().encode('h:a');
    const body = x(new TextEncoder().encode(JSON.stringify({ wp: { kind: 'preset', id: '"><x>', blur: 1e9 }, seq: 'zz', upTo: 4, lastAt: { u: 3 }, sentAt: -4, pending: { wp: {}, at: 1, cmid: 5 } })));
    const blob = new Uint8Array(1 + label.length + body.length);
    blob[0] = label.length;
    blob.set(x(label), 1);
    blob.set(body, 1 + label.length);
    await mk().load('init'); // creates the database
    await put('a', { h: blob });
    const h = await mk().getShared('a');
    expect(h).toMatchObject({ seq: -1, upTo: 4, sentAt: 0, lastAt: { u: 3 } });
    expect(h.wp.kind).toBe('none');
    expect(h.pending).toBeUndefined();
  });
  it('a read of the shared slot that finishes after clearMemory (lock) fills no memory and creates no object URL', async () => {
    const s0 = mk();
    await s0.save('a', photo, JPEG);
    await s0.updateShared('a', set(shared({ pending: { wp: sky, at: 1, cmid: 'm9' } })));
    const s = mk();
    vi.mocked(URL.createObjectURL).mockClear();
    const p = s.load('a');
    s.clearMemory();
    const l = await p;
    expect(l).toMatchObject({ source: 'none', wp: { kind: 'none' } });
    expect(l.url).toBeUndefined();
    expect(l.pending).toBeUndefined();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(s.pendingCmid('a')).toBeUndefined();
    expect((await s.load('a')).pending?.cmid).toBe('m9'); // after the unlock it loads normally
    s.clearMemory();
    expect(s.pendingCmid('a')).toBeUndefined();
  });
  it('concurrent read-modify-writes of one chat do not lose updates', async () => {
    const s = mk();
    await Promise.all([1, 2, 3, 4, 5].map((i) => s.updateShared('a', (h) => ({ h: { ...h, lastAt: { ...h.lastAt, ['u' + i]: i } } }))));
    expect(Object.keys((await s.getShared('a')).lastAt)).toHaveLength(5);
  });
  it('dropAll also removes the shared slot', async () => {
    const s = mk();
    await s.updateShared('a', set(shared()));
    await s.dropAll();
    expect((await mk().load('a')).source).toBe('none');
  });
});

function rawRow(key: string): Promise<{ s?: Uint8Array; p?: Uint8Array; h?: Uint8Array; q?: Uint8Array }> {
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

describe('WallpaperStore: shared photo (ADR-007 update 2026-12-10)', () => {
  const ID2 = '223e4567-e89b-42d3-a456-426614174000';
  const pw: Wallpaper = { kind: 'photo', id: '', blur: 5, dim: 10, pattern: false };
  const slotWith = (id = MEDIA_ID, o: Partial<Shared> = {}): Shared => ({ ...shared({ wp: pw, ref: refOf({ mediaId: id }) }), ...o });
  const jpg = fakeJpeg();

  it('a shared photo without bytes shows the previous preset (or the default); with bytes it shows the photo from the cache', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith(MEDIA_ID, { prev: mint })));
    expect(await s.load('a')).toMatchObject({ source: 'shared', wp: { kind: 'preset', id: 'mint' } });
    await s.updateShared('b', set(slotWith()));
    expect(await s.load('b')).toMatchObject({ source: 'shared', wp: { kind: 'none' } });
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const l = await mk().load('a'); // a fresh store instance = a reload: bytes come from IndexedDB
    expect(l).toMatchObject({ source: 'shared', wp: { kind: 'photo', blur: 5 } });
    expect(l.url).toBeTruthy();
    expect(Array.from((await s.photoBytes('a'))!)).toEqual(Array.from(jpg));
  });
  it('the photo is sealed at rest under its own label q:<chat>: no plaintext, not readable as another part or chat', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith()));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const raw = await rawRow('a');
    expect(raw.q).toBeDefined();
    expect(new TextDecoder('latin1').decode(raw.q!)).not.toContain(String.fromCharCode(...jpg.subarray(8, 20)));
    await put('b', { h: (await rawRow('a')).h, q: raw.q });
    expect((await mk().load('b')).url).toBeUndefined(); // q:a does not open as q:b
    await put('c', { s: raw.q });
    expect((await mk().load('c')).wp.kind).toBe('none');
  });
  it('bytes of another media id are never shown for the current photo', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith(MEDIA_ID, { prev: mint })));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    await s.updateShared('a', (h) => ({ h: { ...h, ref: refOf({ mediaId: ID2 }) } })); // the slot moved to a new photo: old bytes freed
    const raw = await rawRow('a');
    expect(raw.q).toBeUndefined();
    expect(await s.load('a')).toMatchObject({ wp: { id: 'mint' } });
    expect((await s.load('a')).url).toBeUndefined();
  });
  it('a newer shared preset / none replaces a shared photo and frees the cached bytes', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith()));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const url = (await s.load('a')).url!;
    await s.updateShared('a', (h) => ({ h: { ...h, wp: mint, ref: undefined, seq: 9 } }));
    expect((await rawRow('a')).q).toBeUndefined();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    expect(await s.photoBytes('a')).toBeUndefined();
    expect(await mk().load('a')).toMatchObject({ wp: { id: 'mint' } });
  });
  it('my pending photo: bytes are kept while pending, shown as pending, and freed when the Apply is discarded', async () => {
    const s = mk();
    const ref = refOf({ mediaId: ID2 });
    await s.updateShared('a', (h) => ({ h: { ...h, pending: { wp: pw, at: 5, cmid: 'm1', ref } }, photo: { mediaId: ID2, bytes: jpg } }));
    const l = await s.load('a');
    expect(l).toMatchObject({ source: 'pending', wp: { kind: 'photo' }, pending: { cmid: 'm1' } });
    expect(l.url).toBeTruthy();
    expect(await mk().getShared('a')).toMatchObject({ qid: ID2, pending: { ref } });
    await s.updateShared('a', (h) => ({ h: { ...h, pending: undefined } }));
    expect((await rawRow('a')).q).toBeUndefined();
    expect((await mk().getShared('a')).qid).toBeUndefined();
  });
  it('local save / clearLocal keep the shared photo; accepting a shared row keeps it too', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith()));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    await s.save('a', sky);
    expect((await rawRow('a')).q).toBeDefined();
    await s.clearLocal('a');
    expect((await rawRow('a')).q).toBeDefined();
    expect((await s.load('a')).url).toBeTruthy();
    await s.save('a', photo, JPEG);
    expect(Array.from((await s.photoBytes('a'))!)).toEqual(Array.from(JPEG)); // my own photo first
  });
  it('forget (chat deleted) wipes the cached photo; dropAll deletes the database; clearMemory (lock) revokes the object URL', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith()));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const url = (await s.load('a')).url!;
    s.clearMemory();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    await s.forget('a');
    expect(await s.photoBytes('a')).toBeUndefined();
    await s.updateShared('b', set(slotWith()));
    await s.updateShared('b', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    expect(await s.photoBytes('b')).toBeDefined();
    await s.dropAll();
    expect((await idb.databases()).some((d) => d.name === DB_NAME)).toBe(false);
    expect(await mk().photoBytes('b')).toBeUndefined();
  });
  it('a damaged photo part or a hostile reference in storage never produces a photo layer', async () => {
    const s = mk();
    await s.updateShared('a', set(slotWith()));
    await s.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const raw = await rawRow('a');
    await put('a', { h: raw.h, q: new Uint8Array([1, 2, 3]) });
    const l = await mk().load('a');
    expect(l.url).toBeUndefined();
    expect(l.wp.kind).toBe('none');
  });
  it('a read of a shared photo that finishes after clearMemory (lock mid-load) creates no object URL', async () => {
    const s0 = mk();
    await s0.updateShared('a', set(slotWith()));
    await s0.updateShared('a', (h) => ({ h, photo: { mediaId: MEDIA_ID, bytes: jpg } }));
    const s = mk();
    const made = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls.length;
    const p = s.load('a');
    s.clearMemory();
    await p;
    expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls.length).toBe(made);
  });
});
