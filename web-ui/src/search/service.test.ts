// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { CryptoError } from '../crypto/errors';
import { createInlineClient } from './client';
import type { IndexClient } from './protocol';
import { type MsgLite, SearchService, type TextSource } from './service';
import { type IndexStorage, MemoryIndexStorage, deleteIdbIndex, openIdbIndexStorage } from './storage';

class FakeSource implements TextSource {
  msgs = new Map<string, MsgLite[]>();
  listeners = new Set<(chatId: string, m: MsgLite[]) => void>();
  pageCalls = 0;
  failAfter = Infinity;
  hiddenChats = new Set<string>();
  /** Every (chat, seq) that pages returned, in order. */
  reads: { chatId: string; seq: number }[] = [];
  chats = () => [...this.msgs.keys()];
  hidden = (chatId: string) => this.hiddenChats.has(chatId);
  add(chatId: string, n: number, mk: (seq: number) => string, ok = true): void {
    const arr = this.msgs.get(chatId) ?? [];
    for (let i = 0; i < n; i++) {
      const seq = arr.length + 1;
      arr.push({ seq, ts: 1_700_000_000_000 + seq * 60_000, text: mk(seq), ok, outgoing: false, senderUserId: 'u' });
    }
    this.msgs.set(chatId, arr);
  }
  async page(chatId: string, before: number | null, n: number) {
    if (++this.pageCalls > this.failAfter) throw new Error('interrupted');
    const all = this.msgs.get(chatId) ?? [];
    const below = before === null ? all : all.filter((m) => m.seq < before);
    const slice = below.slice(-n);
    for (const m of slice) this.reads.push({ chatId, seq: m.seq });
    return { messages: slice, hasMore: below.length > slice.length };
  }
  async get(chatId: string, seq: number) {
    return this.msgs.get(chatId)?.find((m) => m.seq === seq);
  }
  onStored(cb: (chatId: string, m: MsgLite[]) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  emit(chatId: string, m: MsgLite[]): void {
    for (const l of this.listeners) l(chatId, m);
  }
  /** Durable removal log (what the engine keeps for rows deleted while the index was closed). */
  removals = new Map<string, number[]>();
  deletedListeners = new Set<(chatId: string, seqs: number[]) => void>();
  async pendingRemovals() {
    return [...this.removals].map(([chatId, seqs]) => ({ chatId, seqs: [...seqs] }));
  }
  async ackRemovals(chatId: string, seqs: number[]) {
    const left = (this.removals.get(chatId) ?? []).filter((q) => !seqs.includes(q));
    if (left.length) this.removals.set(chatId, left);
    else this.removals.delete(chatId);
  }
  onDeleted(cb: (chatId: string, seqs: number[]) => void) {
    this.deletedListeners.add(cb);
    return () => this.deletedListeners.delete(cb);
  }
  /** Durable purge log of whole deleted chats (what the engine keeps in `purgeIndex`). */
  purges = new Map<string, number>();
  chatListeners = new Set<(chatId: string) => void>();
  async pendingChatPurges() {
    return [...this.purges].map(([chatId, upTo]) => ({ chatId, upTo }));
  }
  async ackChatPurge(chatId: string) {
    this.purges.delete(chatId);
  }
  onChatDeleted(cb: (chatId: string) => void) {
    this.chatListeners.add(cb);
    return () => this.chatListeners.delete(cb);
  }
  dropChat(chatId: string, upTo: number): void {
    this.msgs.delete(chatId);
    this.purges.set(chatId, upTo);
    for (const l of this.chatListeners) l(chatId);
  }
  erase(chatId: string, seq: number, log = true): void {
    const m = this.msgs.get(chatId)!.find((x) => x.seq === seq)!;
    m.text = null;
    if (log) this.removals.set(chatId, [...(this.removals.get(chatId) ?? []), seq]);
    for (const l of this.deletedListeners) l(chatId, [seq]);
  }
}

const sealMaster = (acct: number) => async (p: Uint8Array) => Uint8Array.from([acct, ...p]);
const openMaster = (acct: number) => async (b: Uint8Array) => {
  if (b[0] !== acct) throw new CryptoError('AUTH_FAILED'); // what Session.openRecord throws for a blob sealed under another key
  return b.slice(1);
};

function setup(o: { source?: FakeSource; storage?: IndexStorage; acct?: number; pageSize?: number; flushEveryDocs?: number; pendingRetryMs?: number } = {}) {
  const source = o.source ?? new FakeSource();
  const storage = o.storage ?? new MemoryIndexStorage();
  let created = 0;
  const svc = new SearchService({
    source,
    sealMaster: sealMaster(o.acct ?? 1),
    openMaster: openMaster(o.acct ?? 1),
    openMeta: async () => storage,
    createClient: () => {
      created++;
      return createInlineClient(async () => storage, () => 1_700_000_000_000 + 1e7);
    },
    deleteDatabase: async () => storage.clear(),
    idle: async () => undefined,
    pageSize: o.pageSize ?? 50,
    flushEveryDocs: o.flushEveryDocs ?? 100,
    pendingRetryMs: o.pendingRetryMs,
  });
  return { svc, source, storage, created: () => created };
}
async function durableRanges(storage: IndexStorage): Promise<[number, number][]> {
  const c = createInlineClient(async () => storage);
  const svc = new SearchService({ source: new FakeSource(), sealMaster: sealMaster(1), openMaster: openMaster(1), openMeta: async () => storage, createClient: () => c, deleteDatabase: async () => undefined, idle: async () => undefined });
  await svc.start();
  const r = await c.ranges('a');
  await svc.lock();
  return r;
}
const until = async (f: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};
// `backfilling` (not `progress === null`, which is also true before the first page is published) marks a finished backfill
const idleDone = (s: SearchService) => until(() => s.state.value === 'ready' && !s.backfilling.value && s.indexed.value > 0);

describe('SearchService', () => {
  it('backfills existing history of every chat and finds it', async () => {
    const { svc, source } = setup();
    source.add('a', 230, (s) => (s === 7 ? 'find the quokka please' : `filler ${s}`));
    source.add('b', 40, (s) => (s === 3 ? 'quokka again' : `other ${s}`));
    await svc.start();
    await idleDone(svc);
    const r = await svc.search('quokka');
    expect(r.rows.map((x) => `${x.chatId}:${x.seq}`).sort()).toEqual(['a:7', 'b:3']);
    expect((await svc.inChat('a', 'quokka')).seqs).toEqual([7]);
    const sn = await svc.snippetOf(r.rows[0]!, r.query, false);
    expect(sn!.segs.some((s) => s.hit)).toBe(true);
  });

  it('indexes the newest pages first so recent history is searchable before the backfill ends', async () => {
    const { svc, source } = setup({ pageSize: 20 });
    source.add('a', 400, (s) => `word${s}`);
    await svc.start();
    await until(() => svc.indexed.value > 0);
    const r = await svc.search('word400');
    expect(r.rows).toHaveLength(1);
  });

  it('progress is calm: monotone 0..1, then null', async () => {
    const { svc, source } = setup({ pageSize: 25 });
    source.add('a', 200, (s) => `w${s} x`);
    const seen: number[] = [];
    svc.progress.subscribe((p) => p.value !== null && seen.push(p.value));
    await svc.start();
    await idleDone(svc);
    expect(seen.length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]! - 1e-9);
    expect(svc.progress.value.value).toBeNull();
  });

  it('backfill is resumable: after an interruption the next run skips what is already indexed', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    source.add('a', 600, (s) => `msg${s} common`);
    const first = setup({ source, storage, pageSize: 50, flushEveryDocs: 100 });
    source.failAfter = 6; // engine "goes away" after 6 pages
    await first.svc.start();
    await until(() => source.pageCalls > 6);
    await new Promise((r) => setTimeout(r, 30));
    await first.svc.lock(); // flushes what was done
    const covered = await durableRanges(storage); // what session 1 made durable
    const before = source.pageCalls;
    const readsBefore = source.reads.length;
    // second session on the same storage
    source.failAfter = Infinity;
    const second = setup({ source, storage });
    await second.svc.start();
    await idleDone(second.svc);
    const calls = source.pageCalls - before;
    expect(calls).toBeLessThan(11); // 600/50 = 12 pages total; the ~6 done ones are jumped over, not re-read
    // strict content check: what session 1 had made durable is NOT read again (except the newest page, always read to learn the top seq)
    const s2 = source.reads.slice(readsBefore);
    const s2Seqs = s2.map((r) => r.seq);
    expect(new Set(s2Seqs).size).toBe(s2Seqs.length); // no message read twice within the session
    expect(covered.length).toBeGreaterThan(0);
    const reread = s2Seqs.filter((q) => covered.some(([a, b]) => q >= a && q <= b));
    expect(reread.length).toBeLessThanOrEqual(50); // at most the first (newest) page overlaps durable ranges
    const skipped = covered.reduce((n, [a, b]) => n + (b - a + 1), 0) - reread.length;
    expect(skipped).toBeGreaterThan(0); // a real part of the history was skipped
    const r = await second.svc.search('common', { limit: 5 });
    expect(r.total).toBe(600);
    // third session: nothing to do
    await second.svc.lock();
    const c0 = source.pageCalls;
    const third = setup({ source, storage });
    await third.svc.start();
    await idleDone(third.svc);
    expect(source.pageCalls - c0).toBeLessThanOrEqual(2);
    expect((await third.svc.search('common', { limit: 1 })).total).toBe(600);
  });

  it('live stored batches become searchable and are not double indexed by the backfill', async () => {
    const { svc, source } = setup();
    source.add('a', 5, () => 'old');
    await svc.start();
    await idleDone(svc);
    const m: MsgLite = { seq: 6, ts: 1_700_000_500_000, text: 'fresh narwhal arrived', ok: true, outgoing: false, senderUserId: 'u' };
    source.msgs.get('a')!.push(m);
    source.emit('a', [m]);
    await until(() => svc.indexed.value > 1);
    await svc.flushNow();
    expect((await svc.search('narwhal')).rows).toHaveLength(1);
    source.emit('a', [m]); // duplicate delivery
    await svc.flushNow();
    expect((await svc.search('narwhal')).total).toBe(1);
  });

  it('phrase queries are verified against the plaintext', async () => {
    const { svc, source } = setup();
    source.add('a', 3, (s) => ['good morning team', 'morning good grief', 'a good very morning'][s - 1]!);
    await svc.start();
    await idleDone(svc);
    const r = await svc.search('"good morning"');
    expect(r.rows.map((x) => x.seq)).toEqual([1]);
    expect((await svc.inChat('a', '"good morning"')).seqs).toEqual([1]);
    expect((await svc.search('good morning ')).rows).toHaveLength(3);
  });

  it('lock(): the index is unusable until start() again; worker/client is closed', async () => {
    const { svc, source, created } = setup();
    source.add('a', 10, () => 'secretive words');
    await svc.start();
    await idleDone(svc);
    await svc.lock();
    expect(svc.state.value).toBe('locked');
    await expect(svc.search('secretive')).rejects.toThrow('LOCKED');
    await expect(svc.inChat('a', 'secretive')).rejects.toThrow('LOCKED');
    await svc.start();
    expect(created()).toBe(2);
    expect((await svc.search('secretive')).rows.length).toBeGreaterThan(0); // persisted index reused (flushed on lock)
  });

  it('wipe(): everything persisted is gone and a new start rebuilds from the engine', async () => {
    const { svc, source, storage } = setup();
    source.add('a', 20, () => 'zebra crossing');
    await svc.start();
    await idleDone(svc);
    await svc.wipe();
    expect(svc.state.value).toBe('off');
    const mem = storage as MemoryIndexStorage;
    expect(mem.meta.size + mem.chunks.size).toBe(0);
    await expect(svc.search('zebra')).rejects.toThrow('LOCKED');
  });

  it('an index sealed under another account key is discarded and rebuilt (no crash, no stale data)', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    source.add('a', 20, () => 'old account words');
    const one = setup({ source, storage, acct: 1 });
    await one.svc.start();
    await idleDone(one.svc);
    await one.svc.lock();
    expect(storage.chunks.size).toBeGreaterThan(0);
    source.msgs.clear();
    source.add('a', 5, () => 'new account content');
    const two = setup({ source, storage, acct: 2 });
    await two.svc.start();
    await idleDone(two.svc);
    expect((await two.svc.search('words')).rows).toHaveLength(0);
    expect((await two.svc.search('content')).rows).toHaveLength(5);
  });

  it('a LOCKED (or any non-crypto) failure while opening the master key never erases the index', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    source.add('a', 20, () => 'precious words');
    const one = setup({ source, storage });
    await one.svc.start();
    await idleDone(one.svc);
    await one.svc.lock();
    const before = storage.chunks.size + storage.meta.size;
    expect(before).toBeGreaterThan(0);
    const locked = new SearchService({
      source: new FakeSource(),
      sealMaster: sealMaster(1),
      openMaster: async () => {
        throw Object.assign(new Error('LOCKED'), { code: 'LOCKED' });
      },
      openMeta: async () => storage,
      createClient: () => createInlineClient(async () => storage),
      deleteDatabase: async () => undefined,
      idle: async () => undefined,
    });
    await expect(locked.start()).rejects.toThrow('LOCKED');
    expect(locked.state.value).toBe('failed');
    expect(storage.chunks.size + storage.meta.size).toBe(before);
    await one.svc.start(); // the same index opens fine once the key is available
    expect((await one.svc.search('precious')).rows).toHaveLength(20);
  });

  it('lock() while the service is still starting wins: the key is dropped, the client is closed, the state stays locked', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    source.add('a', 5, () => 'some words');
    const first = setup({ source, storage });
    await first.svc.start();
    await idleDone(first.svc);
    await first.svc.lock();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let closed = 0;
    const svc = new SearchService({
      source,
      sealMaster: sealMaster(1),
      openMaster: async (b) => {
        await gate; // the sealed master takes a while to open
        return openMaster(1)(b);
      },
      openMeta: async () => storage,
      createClient: () => {
        const c = createInlineClient(async () => storage);
        const close = c.close.bind(c);
        c.close = async () => {
          closed++;
          return close();
        };
        return c;
      },
      deleteDatabase: async () => undefined,
      idle: async () => undefined,
    });
    const started = svc.start();
    await until(() => svc.state.value === 'starting');
    await svc.lock();
    release();
    await started;
    expect(svc.state.value).toBe('locked');
    expect(closed).toBe(1);
    await expect(svc.search('words')).rejects.toThrow('LOCKED');
  });

  it('lock() during start followed by a quick start() (unlock) still ends with a working index', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    source.add('a', 5, () => 'some words');
    const first = setup({ source, storage });
    await first.svc.start();
    await idleDone(first.svc);
    await first.svc.lock();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const svc = new SearchService({
      source,
      sealMaster: sealMaster(1),
      openMaster: async (b) => {
        await gate;
        return openMaster(1)(b);
      },
      openMeta: async () => storage,
      createClient: () => createInlineClient(async () => storage),
      deleteDatabase: async () => undefined,
      idle: async () => undefined,
    });
    const cut = svc.start();
    await until(() => svc.state.value === 'starting');
    await svc.lock();
    const again = svc.start(); // the unlock came before the first start settled
    release();
    await cut;
    await again;
    expect(svc.state.value).toBe('ready');
    expect((await svc.search('words')).rows.length).toBeGreaterThan(0);
  });

  it('a start that fails after lock() ran (the key was dropped meanwhile) leaves the state "locked", not "failed"', async () => {
    const storage = new MemoryIndexStorage();
    const first = setup({ storage });
    await first.svc.start();
    await first.svc.lock();
    let reject!: (e: Error) => void;
    const svc = new SearchService({
      source: new FakeSource(),
      sealMaster: sealMaster(1),
      openMaster: () => new Promise<Uint8Array>((_, rej) => (reject = rej)),
      openMeta: async () => storage,
      createClient: () => createInlineClient(async () => storage),
      deleteDatabase: async () => undefined,
      idle: async () => undefined,
    });
    const started = svc.start();
    await until(() => svc.state.value === 'starting');
    await svc.lock();
    reject(new Error('LOCKED'));
    await expect(started).rejects.toThrow('LOCKED');
    expect(svc.state.value).toBe('locked');
  });

  it('messages that are not decrypted yet are not indexed, and are picked up when they appear', async () => {
    const { svc, source } = setup();
    source.add('a', 3, (s) => `m${s} text`);
    source.msgs.get('a')![1]!.ok = false;
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('m2 ')).rows).toHaveLength(0);
    const m = source.msgs.get('a')![1]!;
    m.ok = true;
    source.emit('a', [m]);
    await svc.flushNow();
    expect((await svc.search('m2 ')).rows).toHaveLength(1);
  });
});

describe('deleted messages leave the index', () => {
  it('a live delete removes the entry and acknowledges the durable log', async () => {
    const { svc, source } = setup();
    source.add('a', 5, (s) => (s === 3 ? 'unique quokka words' : `filler ${s}`));
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('quokka')).rows).toHaveLength(1);
    source.erase('a', 3);
    await until(() => source.removals.size === 0);
    expect((await svc.search('quokka')).rows).toHaveLength(0);
  });

  it('a delete that happened while the index was closed is applied before the first query, even though the backfill thinks the range is done', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    const first = setup({ source, storage });
    source.add('a', 5, (s) => (s === 3 ? 'unique quokka words' : `filler ${s}`));
    await first.svc.start();
    await idleDone(first.svc);
    await first.svc.lock();
    source.erase('a', 3); // closed: only the durable log remembers
    expect(source.removals.get('a')).toEqual([3]);
    const second = setup({ source, storage });
    await second.svc.start();
    await idleDone(second.svc);
    expect((await second.svc.search('quokka')).rows).toHaveLength(0);
    expect(source.removals.size).toBe(0);
  });
});

describe('deleted chats leave the index', () => {
  it('a live chat deletion removes every entry of the chat (and only that chat) in one go and acknowledges the durable log', async () => {
    const { svc, source } = setup();
    source.add('a', 40, (s) => `alpha quokka ${s}`);
    source.add('b', 10, (s) => `bravo quokka ${s}`);
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('quokka')).rows).toHaveLength(50);
    source.dropChat('a', 40);
    await until(() => source.purges.size === 0);
    const rows = (await svc.search('quokka')).rows;
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.chatId === 'b')).toBe(true);
    expect((await svc.search('alpha')).rows).toHaveLength(0);
  });

  it('a deletion that happened while the index was closed is applied before the first query; entries after `upTo` (a re-joined chat) stay', async () => {
    const source = new FakeSource();
    const storage = new MemoryIndexStorage();
    const first = setup({ source, storage });
    source.add('a', 6, (s) => `old quokka ${s}`);
    await first.svc.start();
    await idleDone(first.svc);
    await first.svc.lock();
    source.dropChat('a', 4); // seqs 1..4 were the deleted chat; 5 and 6 belong to the same chat id after a re-join
    expect(source.purges.get('a')).toBe(4);
    const second = setup({ source, storage });
    await second.svc.start();
    await idleDone(second.svc);
    expect(source.purges.size).toBe(0);
    const left = await second.svc.search('quokka');
    expect(left.rows.map((r) => r.seq).sort()).toEqual([5, 6]);
  });
});

describe('review 6: correctness', () => {
  it('undecryptable messages are not forgotten: retried later (no stored event needed) and cleared by a stored event', async () => {
    const { svc, source } = setup({ pendingRetryMs: 20 });
    source.add('a', 6, (s) => `note${s} text`);
    source.msgs.get('a')![2]!.ok = false; // seq 3
    source.msgs.get('a')![4]!.ok = false; // seq 5
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('note3 ')).rows).toHaveLength(0);
    source.msgs.get('a')![2]!.ok = true; // decrypts later, engine emits nothing we see
    await until(() => svc.indexed.value > 0);
    await new Promise((r) => setTimeout(r, 120));
    await svc.flushNow();
    expect((await svc.search('note3 ')).rows).toHaveLength(1);
    expect((await svc.search('note5 ')).rows).toHaveLength(0); // still undecryptable
    const m5 = source.msgs.get('a')![4]!;
    m5.ok = true;
    source.emit('a', [m5]); // the live path
    await svc.flushNow();
    expect((await svc.search('note5 ')).rows).toHaveLength(1);
  });

  it('chats the user left / was removed from are neither indexed nor shown', async () => {
    const { svc, source } = setup();
    source.add('a', 5, () => 'shared zebra');
    source.add('gone', 5, () => 'shared zebra');
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('zebra ')).rows.map((r) => r.chatId).sort()).toEqual(['a', 'a', 'a', 'a', 'a', 'gone', 'gone', 'gone', 'gone', 'gone']);
    source.hiddenChats.add('gone'); // the user leaves
    const r = await svc.search('zebra ');
    expect(new Set(r.rows.map((x) => x.chatId))).toEqual(new Set(['a']));
    // live messages of a closed chat are ignored
    const before = (await svc.search('newword ')).rows.length;
    source.emit('gone', [{ seq: 99, ts: 1, text: 'newword', ok: true, outgoing: false, senderUserId: 'u' }]);
    await svc.flushNow();
    source.hiddenChats.delete('gone');
    expect((await svc.search('newword ')).rows.length).toBe(before);
  });

  it('storage quota exceeded: backfill stops quietly with a calm notice; what was indexed stays searchable', async () => {
    const storage = new MemoryIndexStorage();
    const orig = storage.commit.bind(storage);
    let commits = 0;
    storage.commit = async (ops) => {
      if (++commits > 3) throw new DOMException('full', 'QuotaExceededError');
      return orig(ops);
    };
    const { svc, source } = setup({ storage, flushEveryDocs: 50, pageSize: 50 });
    source.add('a', 800, (s) => `quota${s} filler`);
    await svc.start();
    await until(() => svc.notice.value === 'quota');
    expect(svc.progress.value.value).toBeNull();
    expect(svc.state.value).toBe('ready');
    expect((await svc.search('quota800 ')).rows).toHaveLength(1); // memtable still answers
  });
});

describe('plaintext at rest (raw IndexedDB dump)', () => {
  const MARKERS = ['zqxjkwvmarker', 'qwertzuiop', 'ёжикбезколючек', 'щасливаукраїна'];
  const te = new TextEncoder();
  function utf16le(s: string): Uint8Array {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) {
      b[2 * i] = s.charCodeAt(i) & 255;
      b[2 * i + 1] = s.charCodeAt(i) >> 8;
    }
    return b;
  }
  function contains(hay: Uint8Array, needle: Uint8Array): boolean {
    outer: for (let i = 0; i + needle.length <= hay.length; i++) {
      for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return true;
    }
    return false;
  }
  /** Every byte sequence in every store, plus key paths, as bytes. */
  async function dump(f: IDBFactory): Promise<Uint8Array[]> {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = f.open('chat-search');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const out: Uint8Array[] = [];
    const walk = (v: unknown): void => {
      if (v instanceof Uint8Array) out.push(v);
      else if (typeof v === 'string') out.push(te.encode(v), utf16le(v));
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => (walk(k), walk(x)));
    };
    for (const name of Array.from(db.objectStoreNames)) {
      const st = db.transaction(name).objectStore(name);
      const vals = await new Promise<unknown[]>((res) => ((st.getAll().onsuccess = (e) => res((e.target as IDBRequest).result as unknown[]))));
      const keys = await new Promise<unknown[]>((res) => ((st.getAllKeys().onsuccess = (e) => res((e.target as IDBRequest).result as unknown[]))));
      walk(name);
      vals.forEach(walk);
      keys.forEach(walk);
    }
    db.close();
    return out;
  }

  it('no marker word, token or prefix of it is readable in the database; wipe removes the database', async () => {
    const f = new IDBFactory();
    const source = new FakeSource();
    source.add('chat-1', 300, (s) => `ZQXJKWVMARKER number ${s} qwertzuiop Ёжик безколючек Щасливаукраїна`);
    const svc = new SearchService({
      source,
      sealMaster: sealMaster(1),
      openMaster: openMaster(1),
      openMeta: () => openIdbIndexStorage(f),
      createClient: () => createInlineClient(() => openIdbIndexStorage(f)),
      deleteDatabase: () => deleteIdbIndex(f),
      idle: async () => undefined,
      pageSize: 100,
      flushEveryDocs: 100,
    });
    await svc.start();
    await idleDone(svc);
    expect((await svc.search('zqxjkwvmarker')).total).toBe(300); // really indexed...
    await svc.flushNow();
    const blobs = await dump(f);
    expect(blobs.length).toBeGreaterThan(3);
    const total = blobs.reduce((a, b) => a + b.length, 0);
    expect(total).toBeGreaterThan(1000);
    // ...but not readable: full words, folded words, 5-char prefixes, in UTF-8 and UTF-16
    const needles: string[] = [];
    for (const m of MARKERS) {
      needles.push(m, m.toUpperCase(), 'ёжик', 'ежик', 'безколючек', 'щасливаукраїна', 'щасливаукраина', 'number');
      for (let l = 5; l <= m.length; l++) needles.push(m.slice(0, l));
    }
    for (const n of new Set(needles)) {
      for (const b of blobs) {
        expect(contains(b, te.encode(n)), `utf8 ${n}`).toBe(false);
        expect(contains(b, utf16le(n)), `utf16 ${n}`).toBe(false);
      }
    }
    await svc.wipe();
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = f.open('chat-search');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    expect(Array.from(db.objectStoreNames).length === 0 || (await new Promise<number>((res) => (db.transaction('chunks').objectStore('chunks').count().onsuccess = (e) => res((e.target as IDBRequest).result as number)))) === 0).toBe(true);
    db.close();
  });

  it('control: the scan DOES find plaintext when it is there (the check is not vacuous)', () => {
    expect(contains(te.encode('xx zqxjkwvmarker yy'), te.encode('zqxjkwvmarker'))).toBe(true);
    expect(contains(utf16le('abc'), utf16le('abc'))).toBe(true);
  });
});

export type { IndexClient };
