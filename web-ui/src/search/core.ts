/**
 * IndexCore: encrypted LSM inverted index (docs/SEARCH.md, ADR-002). Runs inside a Worker (or in-process for tests).
 *
 *  memtable (RAM, bounded)  --flush-->  sealed segment  --size-tiered merge-->  bigger sealed segment
 *  segment = sorted terms in ~32 KB sealed chunks (AES-GCM, AAD = segment + chunk number); only the first term of each chunk is
 *  kept in RAM (and in the sealed manifest). Postings are doc keys (chatNo * 2^24 + seq) delta-varint coded + 1 info byte (tf|length).
 *  Nothing on disk is plaintext; terms live only inside sealed chunks. Prefix / typo lookups are contiguous term-range scans.
 */
import { ChunkBuilder, type ChunkEntry, type DecodedChunk, type Postings, chunkCost, decodeChunk, decodePostings, packInfo } from './codec';
import { fuzzyOk, withinOne } from './editdistance';
import { EXACT_WEIGHT, PREFIX_WEIGHT, RECENCY_WEIGHT, TYPO_WEIGHT, bm25, idf, recency } from './ranking';
import type { ParsedQuery } from './query';
import { type Sealer, IndexError } from './sealer';
import type { IndexStorage } from './storage';
import { termFreqs } from './tokenizer';

const SAMPLE_EVERY = 128;
export const SEQ_BITS = 24;
export const CHAT_MUL = 2 ** SEQ_BITS;
export const MAX_SEQ = CHAT_MUL - 1;
const te = new TextEncoder();
const td = new TextDecoder();

export interface IndexDoc {
  chatId: string;
  seq: number;
  ts: number;
  /** null / '' = nothing to index (the seq is still recorded as seen). */
  text: string | null;
}
export interface Hit {
  chatId: string;
  seq: number;
  score: number;
  ts: number;
}
export interface SearchOptions {
  limit?: number;
  chatId?: string;
  /** Allow edit-distance-1 expansions when there are fewer than this many hits (default 8; 0 disables). */
  typoBelow?: number;
}
export interface SearchResult {
  hits: Hit[];
  /** Number of matching documents (before `limit`), capped by the working-set budget. */
  total: number;
  fuzzy: boolean;
  /** The working-set cap was hit (very common term): results are the newest-biased subset. */
  truncated: boolean;
}
export interface CoreOptions {
  storage: IndexStorage;
  sealer: Sealer | null;
  /** Heap budget for the index working set (memtable + chunk cache + query buffers). Default 60 MB. */
  maxHeapBytes?: number;
  chunkTarget?: number;
  compactAt?: number;
  now?: () => number;
  /** Cooperative yield between slices of long work (default: MessageChannel macrotask). */
  yieldFn?: () => Promise<void>;
  /** Runs fn while holding the cross-tab index lock (Web Lock `search-index:<account>`); default: no lock (single user of the storage). */
  exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Highest manifest generation this device has ever seen; a persisted state below it is a rollback -> reset. */
  seenGen?: number;
  /** CPU slice for compaction / flush before yielding to the event loop, ms (default 8). */
  sliceMs?: number;
}
export interface CoreStats {
  docs: number;
  segments: { id: number; level: number; chunks: number; terms: number; postings: number }[];
  memtableBytes: number;
  cacheBytes: number;
  workingSetBudget: number;
  peakAccountedBytes: number;
  chats: number;
  dirty: boolean;
  tombstones: number;
}

interface SegMeta {
  id: number;
  level: number;
  /** First term of every chunk (sorted). */
  first: string[];
  terms: number;
  postings: number;
  bytes: number;
}
interface State {
  v: 1;
  nextChat: number;
  chats: Record<string, number>;
  /** chatNo -> flat [a0,b0,a1,b1...] sorted, disjoint, non-adjacent inclusive ranges of seen seqs. */
  ranges: Record<string, number[]>;
  segs: SegMeta[];
  nextSeg: number;
  docs: number;
  totalLen: number;
  /** docKey -> first segment id for which old postings are alive again. */
  tomb: [number, number][];
  /** chatNo -> flat [seq, ts, ...] samples (every 32nd seq) for recency. */
  ts: Record<string, number[]>;
  /** Manifest generation: +1 on every state write. A writer whose generation is behind the stored one is stale (other tab) and must not write. */
  gen: number;
}

class Memtable {
  terms = new Map<string, { keys: number[]; info: number[] }>();
  bytes = 0;
  docs = 0;
  add(term: string, key: number, info: number): void {
    let e = this.terms.get(term);
    if (!e) {
      e = { keys: [], info: [] };
      this.terms.set(term, e);
      this.bytes += 120 + term.length * 2;
    }
    e.keys.push(key);
    e.info.push(info);
    this.bytes += 17;
  }
  get empty(): boolean {
    return this.terms.size === 0;
  }
}

type Src = { kind: 'seg'; seg: number; chunk: DecodedChunk; entry: ChunkEntry } | { kind: 'mem'; keys: number[]; info: number[]; tag: number };
interface Scored {
  keys: Float64Array;
  scores: Float32Array;
}

const EMPTY: Scored = { keys: new Float64Array(0), scores: new Float32Array(0) };

function mergeMax(a: Scored, b: Scored): Scored {
  if (!a.keys.length) return b;
  if (!b.keys.length) return a;
  const keys = new Float64Array(a.keys.length + b.keys.length);
  const scores = new Float32Array(keys.length);
  let i = 0;
  let j = 0;
  let n = 0;
  while (i < a.keys.length && j < b.keys.length) {
    const x = a.keys[i]!;
    const y = b.keys[j]!;
    if (x < y) {
      keys[n] = x;
      scores[n++] = a.scores[i++]!;
    } else if (y < x) {
      keys[n] = y;
      scores[n++] = b.scores[j++]!;
    } else {
      keys[n] = x;
      scores[n++] = Math.max(a.scores[i++]!, b.scores[j++]!);
    }
  }
  while (i < a.keys.length) {
    keys[n] = a.keys[i]!;
    scores[n++] = a.scores[i++]!;
  }
  while (j < b.keys.length) {
    keys[n] = b.keys[j]!;
    scores[n++] = b.scores[j++]!;
  }
  return { keys: keys.subarray(0, n), scores: scores.subarray(0, n) };
}

function unionMax(lists: Scored[]): Scored {
  let cur = lists.filter((l) => l.keys.length);
  if (!cur.length) return EMPTY;
  while (cur.length > 1) {
    const next: Scored[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? mergeMax(cur[i]!, cur[i + 1]!) : cur[i]!);
    cur = next;
  }
  return cur[0]!;
}

function intersectSum(a: Scored, b: Scored): Scored {
  // a is the shorter list; gallop through b
  const keys = new Float64Array(Math.min(a.keys.length, b.keys.length));
  const scores = new Float32Array(keys.length);
  let n = 0;
  let j = 0;
  const bl = b.keys.length;
  for (let i = 0; i < a.keys.length && j < bl; i++) {
    const x = a.keys[i]!;
    if (b.keys[j]! < x) {
      let step = 1;
      let hi = j + 1;
      while (hi < bl && b.keys[hi]! < x) {
        j = hi;
        step *= 2;
        hi = j + step;
      }
      let lo = j;
      hi = Math.min(hi, bl);
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (b.keys[mid]! < x) lo = mid + 1;
        else hi = mid;
      }
      j = lo;
      if (j >= bl) break;
    }
    if (b.keys[j] === x) {
      keys[n] = x;
      scores[n++] = a.scores[i]! + b.scores[j]!;
      j++;
    }
  }
  return { keys: keys.subarray(0, n), scores: scores.subarray(0, n) };
}

function restrict(l: Scored, lo: number, hi: number): Scored {
  const k = l.keys;
  let a = 0;
  let b = k.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (k[m]! < lo) a = m + 1;
    else b = m;
  }
  const start = a;
  b = k.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (k[m]! < hi) a = m + 1;
    else b = m;
  }
  return { keys: k.subarray(start, a), scores: l.scores.subarray(start, a) };
}

export class IndexCore {
  private st: State = IndexCore.emptyState();
  private mem = new Memtable();
  private frozen: Memtable | null = null;
  private chunkCache = new Map<string, DecodedChunk>();
  private inflight = new Map<string, Promise<DecodedChunk | undefined>>();
  private cacheBytes = 0;
  private peak = 0;
  private dirty = false;
  private tomb = new Map<number, number>();
  private chain: Promise<unknown> = Promise.resolve();
  private active = 0;
  private drainers: (() => void)[] = [];
  private closed = false;
  private compacting = false;
  private readonly budget: number;
  private readonly memBudget: number;
  private readonly cacheBudget: number;
  private readonly queryBudgetPostings: number;
  private readonly chunkTarget: number;
  private readonly compactAt: number;
  private readonly now: () => number;
  private readonly yieldFn: () => Promise<void>;
  /** Bumped when compaction changes the segment list; used to invalidate lookups in flight. */
  private chatsByNo = new Map<number, string>();
  sealer: Sealer | null;
  readonly storage: IndexStorage;
  private readonly rawExclusive: <T>(fn: () => Promise<T>) => Promise<T>;
  private held = 0;
  private readonly seenGen: number;
  private readonly sliceMs: number;

  constructor(o: CoreOptions) {
    this.rawExclusive = o.exclusive ?? ((fn) => fn());
    this.seenGen = o.seenGen ?? 0;
    this.sliceMs = o.sliceMs ?? 8;
    this.storage = o.storage;
    this.sealer = o.sealer;
    this.budget = o.maxHeapBytes ?? 60 * 1024 * 1024;
    this.memBudget = Math.floor(this.budget * 0.25);
    this.cacheBudget = Math.floor(this.budget * 0.4);
    // query buffers: Float64 key + Float32 score + decode temporaries ~ 20 B per posting, at most 25% of the budget
    this.queryBudgetPostings = Math.floor((this.budget * 0.25) / 20);
    this.chunkTarget = o.chunkTarget ?? 32 * 1024;
    this.compactAt = o.compactAt ?? 4;
    this.now = o.now ?? (() => Date.now());
    this.yieldFn = o.yieldFn ?? defaultYield;
  }

  private static emptyState(): State {
    return { v: 1, nextChat: 1, chats: {}, ranges: {}, segs: [], nextSeg: 1, docs: 0, totalLen: 0, tomb: [], ts: {}, gen: 0 };
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------

  /** Loads the sealed state. Throws IndexError WRONG_KEY when the state was sealed under another key (caller wipes and rebuilds). */
  async load(): Promise<void> {
    const sealer = this.need();
    await this.exclusive(async () => {
      const blob = await this.storage.getState();
      if (blob) {
        const plain = await sealer.open('state', blob);
        let st: State;
        try {
          st = JSON.parse(td.decode(plain)) as State;
        } catch {
          throw new IndexError('CORRUPT', 'index state is not valid JSON');
        }
        if (!isState(st)) throw new IndexError('CORRUPT', 'index state has the wrong shape');
        if (st.gen < this.seenGen) throw new IndexError('CORRUPT', 'index state is older than one already seen (rollback)');
        this.st = st;
        this.tomb = new Map(this.st.tomb);
      }
      this.chatsByNo = new Map(Object.entries(this.st.chats).map(([id, no]) => [no, id]));
      // orphan chunks of an interrupted compaction / flush; only ever removed while holding the index lock
      const live = new Set(this.st.segs.map((s) => s.id));
      const orphanSegs = new Set((await this.storage.listChunks()).filter((c) => !live.has(c.seg)).map((c) => c.seg));
      if (orphanSegs.size) await this.storage.commit({ deleteSegs: [...orphanSegs] });
    });
  }

  /** Re-entrant wrapper: the cross-tab lock is held for a whole flush / merge (so another tab's orphan cleanup can never eat chunks in flight). */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    if (this.held > 0) return fn();
    return this.rawExclusive(async () => {
      this.held++;
      try {
        return await fn();
      } finally {
        this.held--;
      }
    });
  }
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.locked(fn);
  }

  /** Current manifest generation. */
  get generation(): number {
    return this.st.gen;
  }

  private need(): Sealer {
    if (this.closed) throw new IndexError('CLOSED');
    if (!this.sealer) throw new IndexError('LOCKED');
    return this.sealer;
  }

  /** Drops the key and every decrypted structure. The index is unusable until a new core is created with the key. */
  close(): void {
    this.closed = true;
    this.sealer = null;
    this.chunkCache.clear();
    this.cacheBytes = 0;
    this.mem = new Memtable();
    this.frozen = null;
    this.st = IndexCore.emptyState();
    this.tomb.clear();
    this.chatsByNo.clear();
  }

  async wipe(): Promise<void> {
    await this.serial(async () => {
      await this.storage.clear();
      this.st = IndexCore.emptyState();
      this.mem = new Memtable();
      this.frozen = null;
      this.chunkCache.clear();
      this.cacheBytes = 0;
      this.tomb.clear();
      this.chatsByNo.clear();
      this.dirty = false;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  // ---- bookkeeping -------------------------------------------------------------------------------------

  private chatNo(chatId: string, create: boolean): number | undefined {
    let no = this.st.chats[chatId];
    if (no === undefined && create) {
      no = this.st.nextChat++;
      this.st.chats[chatId] = no;
      this.chatsByNo.set(no, chatId);
    }
    return no;
  }

  private rangeHas(no: number, seq: number): boolean {
    const r = this.st.ranges[no];
    if (!r) return false;
    let lo = 0;
    let hi = r.length / 2 - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (seq < r[2 * m]!) hi = m - 1;
      else if (seq > r[2 * m + 1]!) lo = m + 1;
      else return true;
    }
    return false;
  }

  private rangeAdd(no: number, seq: number): void {
    const key = String(no);
    const r = (this.st.ranges[key] ??= []);
    let i = 0;
    while (i < r.length && r[i + 1]! < seq - 1) i += 2; // linear is fine: ranges per chat stay tiny
    if (i >= r.length || r[i]! > seq + 1) {
      r.splice(i, 0, seq, seq);
      return;
    }
    if (seq < r[i]!) r[i] = seq;
    if (seq > r[i + 1]!) r[i + 1] = seq;
    while (i + 2 < r.length && r[i + 2]! <= r[i + 1]! + 1) {
      r[i + 1] = Math.max(r[i + 1]!, r[i + 3]!);
      r.splice(i + 2, 2);
    }
  }

  private rangeRemove(no: number, seq: number): void {
    const r = this.st.ranges[String(no)];
    if (!r) return;
    for (let i = 0; i < r.length; i += 2) {
      const a = r[i]!;
      const b = r[i + 1]!;
      if (seq < a || seq > b) continue;
      const repl: number[] = [];
      if (seq > a) repl.push(a, seq - 1);
      if (seq < b) repl.push(seq + 1, b);
      r.splice(i, 2, ...repl);
      return;
    }
  }

  /** Seen ranges of a chat as [a,b] pairs (what the resumable backfill skips). */
  ranges(chatId: string): [number, number][] {
    const no = this.chatNo(chatId, false);
    const r = no === undefined ? [] : (this.st.ranges[String(no)] ?? []);
    const out: [number, number][] = [];
    for (let i = 0; i < r.length; i += 2) out.push([r[i]!, r[i + 1]!]);
    return out;
  }

  /** Number of seen seqs per chat (progress). */
  coverage(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, no] of Object.entries(this.st.chats)) {
      const r = this.st.ranges[String(no)] ?? [];
      let n = 0;
      for (let i = 0; i < r.length; i += 2) n += r[i + 1]! - r[i]! + 1;
      out[id] = n;
    }
    return out;
  }

  /**
   * Recency needs only an approximate timestamp per message: one (seq, ts) sample per 128 seqs, plus ONE "tail" sample for the newest
   * seq that is overwritten as newer messages arrive (so the newest messages stay accurate). The state stays O(docs/128).
   */
  private sampleTs(no: number, seq: number, ts: number): void {
    const arr = (this.st.ts[String(no)] ??= []);
    const lastSeq = arr.length ? arr[arr.length - 2]! : -1;
    if (seq > lastSeq) {
      if (arr.length && lastSeq % SAMPLE_EVERY !== 0) arr.splice(arr.length - 2, 2); // drop the previous tail
      arr.push(seq, ts);
      return;
    }
    if (seq % SAMPLE_EVERY !== 0) return; // older than the tail: only the regular grid is kept
    let i = arr.length - 2;
    while (i >= 0 && arr[i]! > seq) i -= 2;
    if (arr[i] === seq) arr[i + 1] = ts;
    else arr.splice(i + 2, 0, seq, ts);
  }

  private tsOf(no: number, seq: number): number {
    const a = this.st.ts[String(no)];
    if (!a || !a.length) return 0;
    let lo = 0;
    let hi = a.length / 2 - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (a[2 * m]! <= seq) lo = m;
      else hi = m - 1;
    }
    const s0 = a[2 * lo]!;
    const t0 = a[2 * lo + 1]!;
    if (lo + 1 >= a.length / 2) return t0;
    const s1 = a[2 * lo + 2]!;
    const t1 = a[2 * lo + 3]!;
    if (seq <= s0 || s1 === s0) return t0;
    return t0 + ((t1 - t0) * (seq - s0)) / (s1 - s0);
  }

  // ---- writes ------------------------------------------------------------------------------------------

  addDocs(docs: IndexDoc[]): Promise<{ added: number; skipped: number }> {
    return this.serial(async () => {
      this.need();
      let added = 0;
      let skipped = 0;
      for (const d of docs) {
        if (d.seq < 0 || d.seq > MAX_SEQ || !Number.isInteger(d.seq)) {
          skipped++;
          continue;
        }
        const no = this.chatNo(d.chatId, true)!;
        if (this.rangeHas(no, d.seq)) {
          skipped++;
          continue;
        }
        this.rangeAdd(no, d.seq);
        this.sampleTs(no, d.seq, d.ts);
        this.dirty = true;
        if (!d.text) continue;
        const { terms, length } = termFreqs(d.text);
        if (!terms.size) continue;
        const key = no * CHAT_MUL + d.seq;
        for (const [term, tf] of terms) this.mem.add(term, key, packInfo(tf, length));
        this.mem.docs++;
        this.st.docs++;
        this.st.totalLen += length;
        added++;
        this.account();
      }
      if (this.mem.bytes >= this.memBudget) await this.flushLocked();
      return { added, skipped };
    });
  }

  /** Removes a message from the index (tombstone; physically dropped by compaction). */
  remove(chatId: string, seq: number): Promise<void> {
    return this.serial(async () => {
      this.need();
      const no = this.chatNo(chatId, false);
      if (no === undefined || !this.rangeHas(no, seq)) return;
      await this.flushLocked();
      this.tomb.set(no * CHAT_MUL + seq, this.st.nextSeg);
      this.rangeRemove(no, seq);
      this.st.docs = Math.max(0, this.st.docs - 1);
      this.dirty = true;
      await this.writeState();
    });
  }

  /** Removes every indexed message of a chat with seq <= upTo (a deleted chat); one state write for the whole chat. Returns how many seqs were dropped. */
  removeChat(chatId: string, upTo: number = Number.MAX_SAFE_INTEGER): Promise<number> {
    return this.serial(async () => {
      this.need();
      const no = this.chatNo(chatId, false);
      if (no === undefined) return 0;
      const flat = this.st.ranges[String(no)] ?? [];
      if (!flat.length) return 0;
      await this.flushLocked();
      const keep: number[] = [];
      let n = 0;
      for (let i = 0; i < flat.length; i += 2) {
        const a = flat[i]!;
        const b = flat[i + 1]!;
        const hi = Math.min(b, upTo);
        for (let q = a; q <= hi; q++) {
          this.tomb.set(no * CHAT_MUL + q, this.st.nextSeg);
          n++;
        }
        if (b > upTo) keep.push(Math.max(a, upTo + 1), b);
      }
      if (keep.length) this.st.ranges[String(no)] = keep;
      else {
        delete this.st.ranges[String(no)];
        delete this.st.ts[String(no)];
      }
      this.st.docs = Math.max(0, this.st.docs - n);
      this.dirty = true;
      await this.writeState();
      return n;
    });
  }

  /** Replaces a message's text (remove + add). */
  update(doc: IndexDoc): Promise<void> {
    return this.remove(doc.chatId, doc.seq).then(() => this.addDocs([doc]).then(() => undefined));
  }

  flush(): Promise<void> {
    return this.serial(() => this.flushLocked());
  }

  private account(): void {
    const used = this.mem.bytes + this.cacheBytes;
    if (used > this.peak) this.peak = used;
  }

  private async writeState(extra: { putChunks?: { seg: number; n: number; blob: Uint8Array }[]; deleteSegs?: number[] } = {}): Promise<void> {
    const sealer = this.need();
    await this.exclusive(async () => {
      // a stale writer (another tab / a restarted worker advanced the manifest) must never overwrite the newer state
      const cur = await this.storage.getState();
      if (cur) {
        let stored: number;
        try {
          stored = (JSON.parse(td.decode(await sealer.open('state', cur))) as State).gen;
        } catch {
          stored = Infinity;
        }
        if (stored > this.st.gen) throw new IndexError('STALE', 'index was advanced by another writer');
      }
      this.st.tomb = [...this.tomb];
      this.st.gen++;
      try {
        const blob = await sealer.seal('state', te.encode(JSON.stringify(this.st)));
        await this.storage.commit({ ...extra, state: blob });
      } catch (e) {
        this.st.gen--;
        throw e;
      }
      this.dirty = false;
    });
  }

  private flushLocked(): Promise<void> {
    return this.locked(() => this.flushInner());
  }

  private async flushInner(): Promise<void> {
    if (this.mem.empty) {
      if (this.dirty) await this.writeState();
      return;
    }
    const sealer = this.need();
    const mem = this.mem;
    this.frozen = mem;
    this.mem = new Memtable();
    const id = this.st.nextSeg;
    const terms = [...mem.terms.keys()].sort();
    const chunks: { seg: number; n: number; blob: Uint8Array }[] = [];
    const first: string[] = [];
    let builder = new ChunkBuilder();
    let postings = 0;
    let bytes = 0;
    const emit = async (): Promise<void> => {
      if (!builder.count) return;
      const n = chunks.length;
      const blob = await sealer.seal(`chunk|${id}|${n}`, builder.finish());
      chunks.push({ seg: id, n, blob });
      first.push(builder.firstTerm!);
      bytes += blob.length;
      builder = new ChunkBuilder();
    };
    try {
      for (const term of terms) {
        const e = mem.terms.get(term)!;
        builder.add(term, sortPostings(e.keys, e.info));
        postings += e.keys.length;
        if (builder.size >= this.chunkTarget) await emit();
        await this.slice();
      }
      await emit();
      this.st.segs.push({ id, level: 0, first, terms: terms.length, postings, bytes });
      this.st.nextSeg = id + 1;
      await this.writeState({ putChunks: chunks });
    } catch (e) {
      // keep the data: put the frozen memtable back in front of anything newer
      this.st.segs = this.st.segs.filter((s) => s.id !== id);
      this.st.nextSeg = id;
      for (const [t, v] of this.mem.terms) {
        const o = mem.terms.get(t);
        if (o) {
          o.keys.push(...v.keys);
          o.info.push(...v.info);
        } else mem.terms.set(t, v);
      }
      mem.bytes += this.mem.bytes;
      this.mem = mem;
      throw e;
    } finally {
      this.frozen = null;
    }
    void this.maybeCompact();
  }

  // ---- compaction --------------------------------------------------------------------------------------

  private async maybeCompact(): Promise<void> {
    if (this.compacting || this.closed) return;
    this.compacting = true;
    try {
      for (;;) {
        const byLevel = new Map<number, SegMeta[]>();
        for (const s of this.st.segs) byLevel.set(s.level, [...(byLevel.get(s.level) ?? []), s]);
        const pick = [...byLevel.entries()].sort((a, b) => a[0] - b[0]).find(([, v]) => v.length >= this.compactAt);
        if (!pick || this.closed) break;
        await this.serial(() => this.mergeSegments(pick[1].slice(0, this.compactAt), pick[0] + 1));
        await this.yieldFn();
      }
    } catch {
      /* compaction is an optimisation; the next flush retries */
    } finally {
      this.compacting = false;
    }
  }

  /** Test / maintenance hook: compacts until no level has `compactAt` segments (or everything into one with `full`). */
  async compact(full = false): Promise<void> {
    await this.chain;
    if (full) {
      while (this.st.segs.length > 1) {
        const lv = Math.max(...this.st.segs.map((s) => s.level)) + 1;
        await this.serial(() => this.mergeSegments(this.st.segs.slice(0, Math.max(2, this.compactAt)), lv));
      }
    } else {
      this.compacting = false;
      await this.maybeCompact();
    }
  }

  private mergeSegments(inputs: SegMeta[], level: number): Promise<void> {
    return this.locked(() => this.mergeInner(inputs, level));
  }

  private async mergeInner(inputs: SegMeta[], level: number): Promise<void> {
    const sealer = this.need();
    const ids = new Set(inputs.map((s) => s.id));
    if (!inputs.every((s) => this.st.segs.includes(s))) return;
    const outId = this.st.nextSeg++;
    // one cursor per input: sequential chunk reads with 1-chunk lookahead
    interface Cur {
      seg: SegMeta;
      chunkNo: number;
      entries: ChunkEntry[];
      data: Uint8Array;
      pos: number;
      next: Promise<DecodedChunk | undefined> | null;
    }
    const load = (seg: SegMeta, n: number): Promise<DecodedChunk | undefined> => (n < seg.first.length ? this.readChunk(seg.id, n, false) : Promise.resolve(undefined));
    const cur: Cur[] = [];
    for (const seg of inputs) {
      const c = await load(seg, 0);
      if (c) cur.push({ seg, chunkNo: 0, entries: c.entries, data: c.data, pos: 0, next: load(seg, 1) });
    }
    const advance = async (c: Cur): Promise<boolean> => {
      c.pos++;
      if (c.pos < c.entries.length) return true;
      const nx = await c.next;
      c.chunkNo++;
      if (!nx) return false;
      c.entries = nx.entries;
      c.data = nx.data;
      c.pos = 0;
      c.next = load(c.seg, c.chunkNo + 1);
      return true;
    };
    const out: { seg: number; n: number; blob: Uint8Array }[] = [];
    const first: string[] = [];
    let builder = new ChunkBuilder();
    let terms = 0;
    let postings = 0;
    let bytes = 0;
    const written: number[] = [];
    const emit = async (): Promise<void> => {
      if (!builder.count) return;
      const n = written.length;
      const blob = await sealer.seal(`chunk|${outId}|${n}`, builder.finish());
      out.push({ seg: outId, n, blob });
      written.push(n);
      first.push(builder.firstTerm!);
      bytes += blob.length;
      builder = new ChunkBuilder();
      if (out.length >= 8) {
        await this.storage.commit({ putChunks: out.splice(0) });
        await this.yieldFn();
      }
    };
    let alive = cur.slice();
    try {
      while (alive.length) {
        let min = alive[0]!.entries[alive[0]!.pos]!.term;
        for (const c of alive) {
          const t = c.entries[c.pos]!.term;
          if (t < min) min = t;
        }
        const infos: { keys: Float64Array; info: Uint8Array; seg: number }[] = [];
        const still: Cur[] = [];
        for (const c of alive) {
          const e = c.entries[c.pos]!;
          if (e.term === min) {
            const p = decodePostings(c.data, e);
            infos.push({ keys: p.keys, info: p.info, seg: c.seg.id });
            if (await advance(c)) still.push(c);
          } else still.push(c);
        }
        const merged = this.mergePostings(infos);
        if (merged.keys.length) {
          builder.add(min, merged);
          terms++;
          postings += merged.keys.length;
          if (builder.size >= this.chunkTarget) await emit();
        }
        alive = still;
        await this.slice(); // time-sliced: never hold the thread (queries, typing, backfill messages) for more than ~sliceMs
      }
      await emit();
      if (out.length) await this.storage.commit({ putChunks: out.splice(0) });
      // manifest swap: new segment replaces inputs (ids keep their relative age: the output takes the NEWEST input's slot)
      const keep = this.st.segs.filter((s) => !ids.has(s.id));
      const merged: SegMeta = { id: outId, level, first, terms, postings, bytes };
      // segment order = age order; merged data is as old as its newest input, so insert before any segment newer than that
      const maxIn = Math.max(...inputs.map((s) => s.id));
      const idx = keep.findIndex((s) => s.id > maxIn);
      // tombstone thresholds refer to segment ids: the merged segment must not be revived by an old tombstone -> its id is > all inputs
      // but a tombstone minSeg may lie between inputs and outId; postings were already filtered above, so this is safe.
      const nextSegs = idx < 0 ? [...keep, merged] : [...keep.slice(0, idx), merged, ...keep.slice(idx)];
      const prevSegs = this.st.segs;
      this.st.segs = nextSegs;
      // drop tombstones nobody can need any more (no remaining segment older than the threshold)
      for (const [k, v] of [...this.tomb]) if (!this.st.segs.some((s) => s.id < v && s.id !== outId)) this.tomb.delete(k);
      try {
        await this.writeState();
      } catch (e) {
        this.st.segs = prevSegs;
        throw e;
      }
      await this.drainQueries();
      for (const id of ids) this.dropCache(id);
      await this.storage.commit({ deleteSegs: [...ids] });
    } catch (e) {
      await this.storage.commit({ deleteSegs: [outId] }).catch(() => undefined);
      throw e;
    }
  }

  /** Union of sorted posting lists from several segments; dead (tombstoned) docs dropped, duplicates keep the newest segment's info. */
  private mergePostings(lists: { keys: Float64Array; info: Uint8Array; seg: number }[]): Postings {
    let total = 0;
    for (const l of lists) total += l.keys.length;
    const keys = new Float64Array(total);
    const info = new Uint8Array(total);
    const idx = lists.map(() => 0);
    let n = 0;
    const hasTomb = this.tomb.size > 0;
    for (;;) {
      let best = -1;
      let bk = Infinity;
      for (let i = 0; i < lists.length; i++) {
        const p = idx[i]!;
        if (p < lists[i]!.keys.length) {
          const k = lists[i]!.keys[p]!;
          if (k < bk || (k === bk && lists[i]!.seg > lists[best]!.seg)) {
            bk = k;
            best = i;
          }
        }
      }
      if (best < 0) break;
      const l = lists[best]!;
      const p = idx[best]!;
      // skip equal keys in the other lists (older duplicates)
      for (let i = 0; i < lists.length; i++) if (i !== best && lists[i]!.keys[idx[i]!] === bk) idx[i]!++;
      idx[best] = p + 1;
      if (hasTomb) {
        const tm = this.tomb.get(bk);
        if (tm !== undefined && tm > l.seg) continue;
      }
      if (n && keys[n - 1] === bk) continue;
      keys[n] = bk;
      info[n++] = l.info[p]!;
    }
    return { keys: keys.subarray(0, n), info: info.subarray(0, n) };
  }

  private sliceStart = 0;
  /** Yields to the event loop once `sliceMs` of CPU have passed since the last yield. */
  private async slice(): Promise<void> {
    const now = performance.now();
    if (this.sliceStart === 0) this.sliceStart = now;
    if (now - this.sliceStart >= this.sliceMs) {
      await this.yieldFn();
      this.sliceStart = performance.now();
    }
  }

  private dropCache(seg: number): void {
    for (const k of [...this.chunkCache.keys()]) {
      if (k.startsWith(`${seg}:`)) {
        this.cacheBytes -= chunkCost(this.chunkCache.get(k)!);
        this.chunkCache.delete(k);
      }
    }
  }

  private drainQueries(): Promise<void> {
    if (this.active === 0) return Promise.resolve();
    return new Promise((r) => this.drainers.push(r));
  }

  // ---- reads -------------------------------------------------------------------------------------------

  private async readChunk(seg: number, n: number, cache = true): Promise<DecodedChunk | undefined> {
    const key = `${seg}:${n}`;
    const hit = this.chunkCache.get(key);
    if (hit) {
      this.chunkCache.delete(key);
      this.chunkCache.set(key, hit);
      return hit;
    }
    let p = this.inflight.get(key);
    if (!p) {
      p = (async () => {
        const sealer = this.need();
        const [blob] = await this.storage.getChunks([{ seg, n }]);
        if (!blob) return undefined;
        const c = decodeChunk(await sealer.open(`chunk|${seg}|${n}`, blob));
        if (cache) this.putCache(key, c);
        return c;
      })().finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private putCache(key: string, c: DecodedChunk): void {
    const cost = chunkCost(c);
    if (cost > this.cacheBudget / 2) return; // one giant chunk never evicts everything
    this.chunkCache.set(key, c);
    this.cacheBytes += cost;
    while (this.cacheBytes > this.cacheBudget) {
      const oldest = this.chunkCache.keys().next().value as string;
      this.cacheBytes -= chunkCost(this.chunkCache.get(oldest)!);
      this.chunkCache.delete(oldest);
    }
    this.account();
  }

  /** Entries with lo <= term < hi in every segment (hi = null: to the end of the prefix handled by the caller). */
  private async scan(segs: SegMeta[], lo: string, hi: string): Promise<Map<string, Src[]>> {
    const out = new Map<string, Src[]>();
    const jobs = segs.map(async (s) => {
      let i = upperBound(s.first, lo) - 1;
      if (i < 0) i = 0;
      const wanted: number[] = [];
      for (; i < s.first.length && s.first[i]! < hi; i++) wanted.push(i);
      const chunks = await Promise.all(wanted.map((n) => this.readChunk(s.id, n)));
      return { s, chunks };
    });
    for (const { s, chunks } of await Promise.all(jobs)) {
      for (const c of chunks) {
        if (!c) continue;
        // binary search the first entry >= lo
        let a = 0;
        let b = c.entries.length;
        while (a < b) {
          const m = (a + b) >> 1;
          if (c.entries[m]!.term < lo) a = m + 1;
          else b = m;
        }
        for (; a < c.entries.length && c.entries[a]!.term < hi; a++) {
          const e = c.entries[a]!;
          let l = out.get(e.term);
          if (!l) out.set(e.term, (l = []));
          l.push({ kind: 'seg', seg: s.id, chunk: c, entry: e });
        }
      }
    }
    for (const [mem, tag] of [[this.mem, this.st.nextSeg + 1] as const, ...(this.frozen ? [[this.frozen, this.st.nextSeg] as const] : [])]) {
      for (const [term, e] of mem.terms) {
        if (term >= lo && term < hi) {
          let l = out.get(term);
          if (!l) out.set(term, (l = []));
          l.push({ kind: 'mem', keys: e.keys, info: e.info, tag });
        }
      }
    }
    return out;
  }

  private srcCount(srcs: Src[]): number {
    let n = 0;
    for (const s of srcs) n += s.kind === 'seg' ? s.entry.n : s.keys.length;
    return n;
  }

  /** Decoded, merged, tombstone-filtered postings of one term. */
  private postingsOf(srcs: Src[]): Postings {
    const lists: { keys: Float64Array; info: Uint8Array; seg: number }[] = [];
    for (const s of srcs) {
      if (s.kind === 'seg') {
        const p = decodePostings(s.chunk.data, s.entry);
        lists.push({ keys: p.keys, info: p.info, seg: s.seg });
      } else {
        lists.push({ ...sortPostings(s.keys, s.info), seg: s.tag });
      }
    }
    if (lists.length === 1 && this.tomb.size === 0) return lists[0]!;
    return this.mergePostings(lists);
  }

  private scoreList(p: Postings, df: number, weight: number, range: [number, number] | null): Scored {
    const n = this.st.docs || 1;
    const avgdl = this.st.docs ? this.st.totalLen / this.st.docs : 8;
    const iv = idf(n, df);
    let { keys, info } = p;
    if (range) {
      const r = restrict({ keys, scores: new Float32Array(0) }, range[0], range[1]);
      const start = r.keys.byteOffset === keys.byteOffset ? 0 : (r.keys.byteOffset - keys.byteOffset) / 8;
      info = info.subarray(start, start + r.keys.length);
      keys = r.keys;
    }
    const scores = new Float32Array(keys.length);
    for (let i = 0; i < keys.length; i++) scores[i] = bm25(info[i]!, iv, avgdl) * weight;
    return { keys, scores };
  }

  /** Candidate list (AND of all groups) with summed scores; plus metadata. */
  private async evaluate(q: ParsedQuery, chatId: string | undefined, fuzzy: boolean): Promise<{ list: Scored; truncated: boolean; hadTypo: boolean }> {
    const segs = this.st.segs.slice();
    let range: [number, number] | null = null;
    if (chatId !== undefined) {
      const no = this.chatNo(chatId, false);
      if (no === undefined) return { list: EMPTY, truncated: false, hadTypo: false };
      range = [no * CHAT_MUL, (no + 1) * CHAT_MUL];
    }
    let budget = this.queryBudgetPostings;
    let truncated = false;
    let hadTypo = false;
    const groups: Scored[] = [];
    for (const t of q.terms) {
      const lists: Scored[] = [];
      const lo = t.term;
      const hi = t.prefix ? t.term + '￿' : t.term + '\0';
      const found = await this.scan(segs, lo, hi);
      const items: { term: string; srcs: Src[]; n: number; w: number }[] = [];
      for (const [term, srcs] of found) items.push({ term, srcs, n: this.srcCount(srcs), w: term === t.term ? EXACT_WEIGHT : PREFIX_WEIGHT });
      if (fuzzy && fuzzyOk(t.term)) {
        const anchor = [...t.term].slice(0, 2).join('');
        const near = await this.scan(segs, anchor, anchor + '￿');
        const typos: typeof items = [];
        for (const [term, srcs] of near) {
          if (term === t.term || found.has(term)) continue;
          if (withinOne(term, t.term) || (t.prefix && term.length > t.term.length && withinOne(term.slice(0, t.term.length), t.term))) typos.push({ term, srcs, n: this.srcCount(srcs), w: TYPO_WEIGHT });
        }
        typos.sort((a, b) => b.n - a.n);
        if (typos.length) hadTypo = true;
        items.push(...typos.slice(0, 24));
      }
      items.sort((a, b) => b.n - a.n);
      for (const it of items) {
        if (budget <= 0) {
          truncated = true;
          break;
        }
        const p = this.postingsOf(it.srcs);
        budget -= p.keys.length;
        lists.push(this.scoreList(p, p.keys.length, it.w, range));
      }
      groups.push(unionMax(lists));
      if (!groups[groups.length - 1]!.keys.length) return { list: EMPTY, truncated, hadTypo };
    }
    groups.sort((a, b) => a.keys.length - b.keys.length);
    let acc = groups[0] ?? EMPTY;
    for (let i = 1; i < groups.length && acc.keys.length; i++) acc = intersectSum(acc, groups[i]!);
    return { list: acc, truncated, hadTypo };
  }

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    this.need();
    this.active++;
    try {
      return await fn();
    } finally {
      if (--this.active === 0) for (const d of this.drainers.splice(0)) d();
    }
  }

  async search(q: ParsedQuery, opts: SearchOptions = {}): Promise<SearchResult> {
    return this.guarded(async () => {
      const limit = opts.limit ?? 50;
      const typoBelow = opts.typoBelow ?? 8;
      if (q.empty) return { hits: [], total: 0, fuzzy: false, truncated: false };
      let r = await this.evaluate(q, opts.chatId, false);
      let fuzzy = false;
      if (typoBelow > 0 && r.list.keys.length < typoBelow && q.terms.some((t) => fuzzyOk(t.term))) {
        const r2 = await this.evaluate(q, opts.chatId, true);
        if (r2.list.keys.length > r.list.keys.length) {
          r = r2;
          fuzzy = r2.hadTypo;
        }
      }
      const { keys, scores } = r.list;
      const now = this.now();
      // bounded min-heap on final score
      const heapK: number[] = [];
      const heapS: number[] = [];
      const push = (k: number, s: number): void => {
        if (heapK.length < limit) {
          heapK.push(k);
          heapS.push(s);
          let i = heapK.length - 1;
          while (i > 0) {
            const p = (i - 1) >> 1;
            if (heapS[p]! <= heapS[i]!) break;
            [heapK[p], heapK[i]] = [heapK[i]!, heapK[p]!];
            [heapS[p], heapS[i]] = [heapS[i]!, heapS[p]!];
            i = p;
          }
        } else if (s > heapS[0]!) {
          heapK[0] = k;
          heapS[0] = s;
          let i = 0;
          for (;;) {
            const l = 2 * i + 1;
            const rr = l + 1;
            let m = i;
            if (l < heapS.length && heapS[l]! < heapS[m]!) m = l;
            if (rr < heapS.length && heapS[rr]! < heapS[m]!) m = rr;
            if (m === i) break;
            [heapK[m], heapK[i]] = [heapK[i]!, heapK[m]!];
            [heapS[m], heapS[i]] = [heapS[i]!, heapS[m]!];
            i = m;
          }
        }
      };
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]!;
        const no = Math.floor(k / CHAT_MUL);
        const ts = this.tsOf(no, k - no * CHAT_MUL);
        push(k, scores[i]! * (1 + RECENCY_WEIGHT * recency(now, ts)));
      }
      const order = heapK.map((k, i) => ({ k, s: heapS[i]! })).sort((a, b) => b.s - a.s || b.k - a.k);
      const hits: Hit[] = order.map(({ k, s }) => {
        const no = Math.floor(k / CHAT_MUL);
        const seq = k - no * CHAT_MUL;
        return { chatId: this.chatsByNo.get(no) ?? '', seq, score: s, ts: this.tsOf(no, seq) };
      });
      return { hits, total: keys.length, fuzzy, truncated: r.truncated };
    });
  }

  /** All matching seqs of one chat, ascending (in-chat navigation). Capped at `cap`, keeping the NEWEST. */
  async matchSeqs(chatId: string, q: ParsedQuery, cap = 5000): Promise<{ seqs: number[]; total: number; fuzzy: boolean }> {
    return this.guarded(async () => {
      if (q.empty) return { seqs: [], total: 0, fuzzy: false };
      let r = await this.evaluate(q, chatId, false);
      let fuzzy = false;
      if (r.list.keys.length < 8 && q.terms.some((t) => fuzzyOk(t.term))) {
        const r2 = await this.evaluate(q, chatId, true);
        if (r2.list.keys.length > r.list.keys.length) {
          r = r2;
          fuzzy = r2.hadTypo;
        }
      }
      const no = this.chatNo(chatId, false)!;
      const all = Array.from(r.list.keys, (k) => k - no * CHAT_MUL);
      return { seqs: all.length > cap ? all.slice(all.length - cap) : all, total: all.length, fuzzy };
    });
  }

  stats(): CoreStats {
    return {
      docs: this.st.docs,
      segments: this.st.segs.map((s) => ({ id: s.id, level: s.level, chunks: s.first.length, terms: s.terms, postings: s.postings })),
      memtableBytes: this.mem.bytes,
      cacheBytes: this.cacheBytes,
      workingSetBudget: this.budget,
      peakAccountedBytes: this.peak,
      chats: Object.keys(this.st.chats).length,
      dirty: this.dirty || !this.mem.empty,
      tombstones: this.tomb.size,
    };
  }

  /** Bytes on disk for the segments (sealed chunk sizes) - exact for what the index wrote. */
  diskBytes(): number {
    return this.st.segs.reduce((a, s) => a + s.bytes, 0);
  }
}

const mc = typeof MessageChannel === 'function' ? new MessageChannel() : null;
const mcWaiters: (() => void)[] = [];
if (mc) mc.port1.onmessage = () => mcWaiters.shift()?.();
/** Macrotask yield without the 4 ms timer clamp. */
function defaultYield(): Promise<void> {
  if (!mc) return new Promise((r) => setTimeout(r, 0));
  return new Promise((r) => {
    mcWaiters.push(r);
    mc.port2.postMessage(0);
  });
}

function isState(s: unknown): s is State {
  const x = s as State | null;
  return (
    !!x && typeof x === 'object' && x.v === 1 && typeof x.nextChat === 'number' && typeof x.nextSeg === 'number' && typeof x.docs === 'number' && typeof x.totalLen === 'number' &&
    typeof x.gen === 'number' && !!x.chats && typeof x.chats === 'object' && !!x.ranges && typeof x.ranges === 'object' && !!x.ts && typeof x.ts === 'object' && Array.isArray(x.segs) && Array.isArray(x.tomb) &&
    x.segs.every((g) => g && typeof g.id === 'number' && Array.isArray(g.first))
  );
}

function upperBound(a: string[], x: string): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m]! <= x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Memtable postings -> sorted, de-duplicated typed arrays. */
function sortPostings(keys: number[], info: number[]): Postings {
  const n = keys.length;
  let sorted = true;
  for (let i = 1; i < n; i++) if (keys[i]! <= keys[i - 1]!) sorted = false;
  if (sorted) return { keys: Float64Array.from(keys), info: Uint8Array.from(info) };
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => keys[a]! - keys[b]! || a - b);
  const k = new Float64Array(n);
  const f = new Uint8Array(n);
  let m = 0;
  for (const i of idx) {
    if (m && k[m - 1] === keys[i]) {
      f[m - 1] = info[i]!; // later add of the same doc wins
      continue;
    }
    k[m] = keys[i]!;
    f[m++] = info[i]!;
  }
  return { keys: k.subarray(0, m), info: f.subarray(0, m) };
}
