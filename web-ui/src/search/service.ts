/**
 * SearchService (main thread): owns the index client, keeps it fed (live `stored` batches + resumable backfill), runs queries
 * and turns hits into verified results / snippets using the plaintext the ENGINE decrypts on demand. The index itself never holds text.
 */
import { signal } from '@preact/signals';
import { CryptoError } from '../crypto/errors';
import type { IndexDoc, SearchResult } from './core';
import type { IndexClient } from './protocol';
import { type ParsedQuery, parseQuery } from './query';
import { deriveIndexKey } from './sealer';
import type { IndexStorage } from './storage';
import { type Snippet, snippet as makeSnippet, verifyPhrases } from './text';

export interface MsgLite {
  seq: number;
  ts: number;
  /** Indexable text (null: nothing to index). */
  text: string | null;
  /** false: not decrypted yet / failed -> not indexed and not marked as seen. */
  ok: boolean;
  outgoing: boolean;
  senderUserId: string;
}

export interface TextSource {
  chats(): string[];
  /** Chats the user left / was removed from: still in the store, but never shown in search results and not indexed. */
  hidden?(chatId: string): boolean;
  /** Ascending page of the messages before `beforeSeq` (null = newest). */
  page(chatId: string, beforeSeq: number | null, n: number): Promise<{ messages: MsgLite[]; hasMore: boolean }>;
  get(chatId: string, seq: number): Promise<MsgLite | undefined>;
  /** Decrypted messages committed by the engine. */
  onStored(cb: (chatId: string, msgs: MsgLite[]) => void): () => void;
  /** Messages erased by "delete for me / for everyone": their index entries must go. `pendingRemovals` is durable (a delete can arrive while the index is closed). */
  pendingRemovals?(): Promise<{ chatId: string; seqs: number[] }[]>;
  ackRemovals?(chatId: string, seqs: number[]): Promise<void>;
  onDeleted?(cb: (chatId: string, seqs: number[]) => void): () => void;
  /** Whole chats erased from this device: every indexed entry of the chat (up to `upTo`) must go. Durable like `pendingRemovals`. */
  pendingChatPurges?(): { chatId: string; upTo: number }[] | Promise<{ chatId: string; upTo: number }[]>;
  ackChatPurge?(chatId: string): Promise<void>;
  onChatDeleted?(cb: (chatId: string) => void): () => void;
}

export type ServiceState = 'off' | 'starting' | 'ready' | 'locked' | 'failed';

export interface ServiceDeps {
  source: TextSource;
  /** Seals / opens the 32-byte index master with the account key (engine session). */
  sealMaster(plain: Uint8Array): Promise<Uint8Array>;
  openMaster(blob: Uint8Array): Promise<Uint8Array>;
  /** Main-thread view of the index database (master key blob only). */
  openMeta(): Promise<IndexStorage>;
  createClient(): IndexClient & { terminate?: () => void };
  /** Removes the database entirely (logout). */
  deleteDatabase(): Promise<unknown>;
  idle?: () => Promise<void>;
  /** Web Lock name for cross-tab serialisation (`search-index:<account>`). */
  lockName?: string;
  /** Persisted high-water mark of the manifest generation (localStorage in the app): lower generation on disk = rollback. */
  gens?: { get(): number; set(n: number): void };
  /** Retry cadence for messages that were not decryptable yet (default 30 s). */
  pendingRetryMs?: number;
  pageSize?: number;
  flushEveryDocs?: number;
  maxHeapBytes?: number;
}

export interface Progress {
  /** 0..1 while the history backfill runs, null when complete / not running. */
  value: number | null;
}

export interface ResultRow {
  chatId: string;
  seq: number;
  ts: number;
  score: number;
}

export interface SearchOutput {
  query: ParsedQuery;
  rows: ResultRow[];
  total: number;
  fuzzy: boolean;
  truncated: boolean;
}

const PHRASE_CANDIDATES = 400;

export class SearchService {
  readonly state = signal<ServiceState>('off');
  readonly progress = signal<Progress>({ value: null });
  /** True from the start of a history backfill until it has read every chat and flushed (progress alone is null before the first page and after the last). */
  readonly backfilling = signal(false);
  /** Bumped when new documents became searchable (UI may re-run the current query). */
  readonly indexed = signal(0);
  /** Calm one-line notice for the UI (null = nothing to say). */
  readonly notice = signal<'quota' | null>(null);
  private pending = new Map<string, Set<number>>();
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private client: (IndexClient & { terminate?: () => void }) | null = null;
  private gen = 0;
  private unsub: (() => void) | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private cache = new Map<string, MsgLite | null>();
  private starting: Promise<void> | null = null;
  private live: Promise<unknown> = Promise.resolve();
  private readonly idle: () => Promise<void>;

  constructor(private readonly d: ServiceDeps) {
    this.idle =
      d.idle ??
      (() =>
        new Promise<void>((res) => {
          const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
          if (ric) ric(() => res(), { timeout: 250 });
          else setTimeout(res, 30);
        }));
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------

  start(): Promise<void> {
    if (this.state.value === 'ready') return Promise.resolve();
    if (!this.starting) {
      // only the start that is still the current one clears the slot (a start cut off by lock() must not clear its successor)
      const p: Promise<void> = this.doStart().finally(() => {
        if (this.starting === p) this.starting = null;
      });
      this.starting = p;
    }
    return this.starting;
  }

  private async doStart(): Promise<void> {
    this.state.value = 'starting';
    const gen = ++this.gen;
    try {
      const meta = await this.d.openMeta();
      let master: Uint8Array | undefined;
      try {
        const blob = await meta.getMeta('master');
        if (blob) master = await this.d.openMaster(blob);
      } catch (e) {
        // Sealed under an older account key (wiped/recreated account): the whole index is unreadable -> start over.
        // Only a failed authentication / unreadable blob means that. Anything else (LOCKED, a storage error) must NOT erase the index.
        if (!(e instanceof CryptoError && (e.code === 'AUTH_FAILED' || e.code === 'MALFORMED'))) {
          meta.close();
          throw e;
        }
        await meta.clear();
        master = undefined;
      }
      if (!master) {
        master = crypto.getRandomValues(new Uint8Array(32));
        await meta.putMeta('master', await this.d.sealMaster(master));
      }
      const key = await deriveIndexKey(master);
      master.fill(0);
      meta.close();
      const client = this.d.createClient();
      const init = await client.init(key, { maxHeapBytes: this.d.maxHeapBytes, lockName: this.d.lockName, seenGen: this.d.gens?.get() });
      this.d.gens?.set(init.gen);
      if (gen !== this.gen) {
        await client.close();
        return;
      }
      this.client = client;
      // erase what was deleted while the index was closed BEFORE anything can be searched
      for (const { chatId, seqs } of (await this.d.source.pendingRemovals?.()) ?? []) await this.removeDocs(client, chatId, seqs);
      if (gen !== this.gen) return; // teardown/wipe ran meanwhile and already closed this client
      await this.purgeChats(client);
      if (gen !== this.gen) return;
      const offStored = this.d.source.onStored((chatId, msgs) => this.onStored(chatId, msgs));
      const offDeleted = this.d.source.onDeleted?.((chatId, seqs) => {
        for (const q of seqs) this.pending.get(chatId)?.delete(q);
        this.live = this.live.then(() => this.removeDocs(client, chatId, seqs)).catch((e) => this.failed(e));
      });
      const offChat = this.d.source.onChatDeleted?.(() => {
        this.live = this.live.then(() => this.purgeChats(client)).catch((e) => this.failed(e));
      });
      this.unsub = () => {
        offStored();
        offDeleted?.();
        offChat?.();
      };
      this.state.value = 'ready';
      void this.backfill(gen);
    } catch (e) {
      if (gen === this.gen) this.state.value = 'failed'; // locked / wiped meanwhile: keep that state
      throw e;
    }
  }

  /** Removes the entries of chats that were deleted from this device (also what was recorded while the index was closed). */
  private async purgeChats(c: IndexClient): Promise<void> {
    for (const { chatId, upTo } of (await this.d.source.pendingChatPurges?.()) ?? []) {
      await c.removeChat(chatId, upTo);
      this.pending.delete(chatId);
      for (const k of [...this.cache.keys()]) if (k.startsWith(`${chatId}:`)) this.cache.delete(k);
      const g = await c.flush(); // durable before the purge is acknowledged
      this.d.gens?.set(g);
      await this.d.source.ackChatPurge?.(chatId);
      this.indexed.value++;
    }
  }

  private async removeDocs(c: IndexClient, chatId: string, seqs: number[]): Promise<void> {
    for (const seq of seqs) {
      await c.remove(chatId, seq);
      this.cache.delete(`${chatId}:${seq}`);
    }
    const g = await c.flush(); // durable before the removal is acknowledged
    this.d.gens?.set(g);
    await this.d.source.ackRemovals?.(chatId, seqs);
    this.indexed.value++;
  }

  private onStored(chatId: string, msgs: MsgLite[]): void {
    const c = this.client;
    if (!c) return;
    const docs = msgs.filter((m) => m.ok).map((m): IndexDoc => ({ chatId, seq: m.seq, ts: m.ts, text: m.text }));
    if (!docs.length) return;
    for (const m of docs) this.pending.get(chatId)?.delete(m.seq);
    if (this.d.source.hidden?.(chatId)) return;
    this.live = this.live.then(() => c.addDocs(docs)).then(
      () => {
        this.indexed.value++;
        this.flushSoon();
      },
      (e) => this.failed(e),
    );
  }

  private flushSoon(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => void this.flushNow(), 15_000);
  }

  /** Makes everything indexed so far durable (also called when the page is hidden). */
  async flushNow(): Promise<void> {
    clearTimeout(this.flushTimer);
    try {
      await this.live;
      const g = await this.client?.flush();
      if (g !== undefined) this.d.gens?.set(g);
    } catch (e) {
      this.failed(e);
    }
  }

  /** Error policy for background work: STALE (another writer advanced the index) -> reopen from disk; QUOTA -> calm notice. */
  private failed(e: unknown): void {
    const code = (e as { code?: unknown } | null)?.code;
    const name = (e as { name?: string } | null)?.name;
    if (code === 'QUOTA' || name === 'QuotaExceededError') this.notice.value = 'quota';
    else if (code === 'STALE') {
      void this.lock().then(() => this.start()).catch(() => undefined);
    }
  }

  private async teardown(): Promise<void> {
    this.gen++;
    clearTimeout(this.flushTimer);
    clearTimeout(this.pendingTimer);
    this.unsub?.();
    this.unsub = null;
    const c = this.client;
    this.client = null;
    this.cache.clear();
    this.pending.clear();
    this.progress.value = { value: null };
    this.backfilling.value = false;
    if (c) {
      try {
        await this.live;
        {
          const g = await c.flush();
          this.d.gens?.set(g);
        }
      } catch {
        /* locked meanwhile: unflushed docs are re-read from the store by the next backfill */
      }
      await c.close();
    }
  }

  /** App locked / tab passive: flush, drop the key, terminate the worker. The persisted index stays sealed. */
  async lock(): Promise<void> {
    this.starting = null; // a start() after this (a quick unlock) must begin afresh, not join the cut-off one
    const done = this.teardown();
    this.state.value = 'locked'; // set before the flush is awaited: a start() that follows must not be overwritten by this
    await done;
  }

  /** Logout / wipe: erase every byte of the index. */
  async wipe(): Promise<void> {
    const c = this.client;
    this.gen++;
    clearTimeout(this.flushTimer);
    clearTimeout(this.pendingTimer);
    this.pending.clear();
    this.notice.value = null;
    this.unsub?.();
    this.unsub = null;
    this.client = null;
    this.cache.clear();
    if (c) {
      await c.wipe().catch(() => undefined);
      await c.close();
    }
    await this.d.deleteDatabase();
    this.progress.value = { value: null };
    this.backfilling.value = false;
    this.state.value = 'off';
  }

  // ---- backfill ----------------------------------------------------------------------------------------

  private async backfill(gen: number): Promise<void> {
    this.backfilling.value = true;
    try {
      await this.runBackfill(gen);
    } finally {
      if (gen === this.gen) this.backfilling.value = false;
    }
  }

  private async runBackfill(gen: number): Promise<void> {
    const PAGE = this.d.pageSize ?? 100;
    const FLUSH_EVERY = this.d.flushEveryDocs ?? 5000;
    const alive = (): boolean => gen === this.gen && !!this.client;
    const newest = new Map<string, number>();
    const cursor = new Map<string, number | null>();
    const done = new Set<string>();
    let sinceFlush = 0;
    const publish = (): void => {
      let total = 0;
      let left = 0;
      for (const [id, n] of newest) {
        total += n;
        left += done.has(id) ? 0 : Math.max(0, (cursor.get(id) ?? n + 1) - 1);
      }
      const chats = this.d.source.chats();
      const pending = chats.some((id) => !done.has(id));
      this.progress.value = { value: pending && total > 0 ? Math.min(1, Math.max(0, 1 - left / total)) : null };
    };
    try {
      for (;;) {
        const chats = this.d.source.chats().filter((id) => !done.has(id));
        if (!chats.length) break;
        for (const chatId of chats) {
          if (!alive()) return;
          if (this.d.source.hidden?.(chatId)) {
            done.add(chatId); // left / removed chats are not indexed or searched
            continue;
          }
          const c = this.client!;
          let before = cursor.get(chatId) ?? null;
          if (before !== null) {
            const ranges = await c.ranges(chatId);
            const hit = ranges.find(([a, b]) => before! - 1 >= a && before! - 1 <= b);
            if (hit) before = hit[0];
            if (before <= 1) {
              done.add(chatId);
              continue;
            }
          }
          let page: { messages: MsgLite[]; hasMore: boolean };
          try {
            page = await this.d.source.page(chatId, before, PAGE);
          } catch {
            done.add(chatId);
            continue;
          }
          if (!alive()) return;
          const msgs = page.messages;
          if (before === null && msgs.length) newest.set(chatId, msgs[msgs.length - 1]!.seq);
          const docs = msgs.filter((m) => m.ok).map((m): IndexDoc => ({ chatId, seq: m.seq, ts: m.ts, text: m.text }));
          // messages that are not decrypted yet: remembered and retried (the backfill moves on, but never forgets them)
          for (const m of msgs) {
            if (m.ok) continue;
            let set = this.pending.get(chatId);
            if (!set) this.pending.set(chatId, (set = new Set()));
            set.add(m.seq);
          }
          if (docs.length) {
            await this.live; // keep ordering with live batches
            await c.addDocs(docs);
            sinceFlush += docs.length;
            this.indexed.value++;
          }
          if (!msgs.length || !page.hasMore) {
            done.add(chatId);
            if (!newest.has(chatId)) newest.set(chatId, 0);
          } else cursor.set(chatId, msgs[0]!.seq);
          if (sinceFlush >= FLUSH_EVERY) {
            sinceFlush = 0;
            {
          const g = await c.flush();
          this.d.gens?.set(g);
        }
          }
          publish();
          await this.idle();
        }
      }
      if (alive()) {
        {
          const g = await this.client!.flush();
          this.d.gens?.set(g);
        }
        this.progress.value = { value: null };
        this.indexed.value++;
        this.schedulePending(gen);
      }
    } catch (e) {
      if (gen === this.gen) {
        this.progress.value = { value: null };
        this.failed(e); // quota -> calm notice; stale -> reopen
      }
    }
  }

  /** Retries messages that were still undecryptable when the backfill passed them (live `stored` events remove them too). */
  private schedulePending(gen: number): void {
    clearTimeout(this.pendingTimer);
    if (![...this.pending.values()].some((s) => s.size)) return;
    this.pendingTimer = setTimeout(() => void this.retryPending(gen), this.d.pendingRetryMs ?? 30_000);
  }

  private async retryPending(gen: number): Promise<void> {
    const c = this.client;
    if (!c || gen !== this.gen) return;
    for (const [chatId, seqs] of [...this.pending]) {
      for (const seq of [...seqs]) {
        try {
          const m = await this.d.source.get(chatId, seq);
          if (!m) seqs.delete(seq);
          else if (m.ok) {
            await this.live;
            await c.addDocs([{ chatId, seq, ts: m.ts, text: m.text }]);
            seqs.delete(seq);
            this.indexed.value++;
          }
        } catch (e) {
          this.failed(e);
        }
      }
    }
    this.schedulePending(gen);
  }

  // ---- queries -----------------------------------------------------------------------------------------

  private ensure(): IndexClient {
    if (!this.client || this.state.value !== 'ready') throw new Error('LOCKED');
    return this.client;
  }

  /** Message by (chat, seq) from the engine (small LRU). */
  async message(chatId: string, seq: number): Promise<MsgLite | undefined> {
    const k = `${chatId}:${seq}`;
    if (this.cache.has(k)) {
      const v = this.cache.get(k)!;
      this.cache.delete(k);
      this.cache.set(k, v);
      return v ?? undefined;
    }
    const m = await this.d.source.get(chatId, seq);
    this.cache.set(k, m ?? null);
    if (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value as string);
    return m;
  }

  async search(text: string, o: { chatId?: string; limit?: number } = {}): Promise<SearchOutput> {
    const q = parseQuery(text);
    const c = this.ensure();
    const limit = o.limit ?? 100;
    const phrase = q.phrases.length > 0;
    const hidden = this.d.source.hidden;
    const r: SearchResult = await c.search(q, { chatId: o.chatId, limit: (phrase ? PHRASE_CANDIDATES : limit) + (hidden ? 100 : 0) });
    let rows: ResultRow[] = r.hits.filter((h) => !hidden?.(h.chatId)).map((h) => ({ chatId: h.chatId, seq: h.seq, ts: h.ts, score: h.score }));
    let total = r.total;
    if (!phrase) rows = rows.slice(0, limit);
    if (phrase) {
      const kept: ResultRow[] = [];
      for (const row of rows) {
        const m = await this.message(row.chatId, row.seq);
        if (m?.text && verifyPhrases(m.text, q)) kept.push({ ...row, ts: m.ts || row.ts });
        if (kept.length >= limit) break;
      }
      rows = kept;
      total = kept.length;
    }
    return { query: q, rows, total, fuzzy: r.fuzzy, truncated: r.truncated };
  }

  /** Snippet of a result row (loads and decrypts that one message). */
  async snippetOf(row: { chatId: string; seq: number }, q: ParsedQuery, fuzzy: boolean): Promise<Snippet | null> {
    const m = await this.message(row.chatId, row.seq);
    if (!m?.text) return null;
    return makeSnippet(m.text, q, { fuzzy });
  }

  /** Matches inside one chat, ascending seqs (phrases verified against the text). */
  async inChat(chatId: string, text: string): Promise<{ query: ParsedQuery; seqs: number[]; fuzzy: boolean }> {
    const q = parseQuery(text);
    const c = this.ensure();
    const r = await c.matchSeqs(chatId, q, 5000);
    let seqs = r.seqs;
    if (q.phrases.length) {
      const kept: number[] = [];
      for (const s of seqs) {
        const m = await this.message(chatId, s);
        if (m?.text && verifyPhrases(m.text, q)) kept.push(s);
      }
      seqs = kept;
    }
    return { query: q, seqs, fuzzy: r.fuzzy };
  }

  async stats(): Promise<Awaited<ReturnType<IndexClient['stats']>> | null> {
    return this.client ? this.client.stats() : null;
  }
}
