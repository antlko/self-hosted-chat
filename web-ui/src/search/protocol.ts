import type { CoreStats, Hit, IndexDoc, SearchOptions, SearchResult } from './core';
import type { ParsedQuery } from './query';

/** Everything the main thread can ask the index (identical for the Worker and the in-process client). */
export interface IndexClient {
  /** Opens (or creates) the index with the sealed-blob key. `reset` is true when an index sealed under another key was discarded. */
  init(key: CryptoKey, o?: { maxHeapBytes?: number; lockName?: string; seenGen?: number }): Promise<{ reset: boolean; docs: number; gen: number }>;
  addDocs(docs: IndexDoc[]): Promise<{ added: number; skipped: number }>;
  remove(chatId: string, seq: number): Promise<void>;
  /** Removes every indexed message of a deleted chat (seq <= upTo). */
  removeChat(chatId: string, upTo?: number): Promise<number>;
  update(doc: IndexDoc): Promise<void>;
  /** Resolves with the manifest generation after the flush (the caller remembers it to detect rollbacks). */
  flush(): Promise<number>;
  search(q: ParsedQuery, o?: SearchOptions): Promise<SearchResult>;
  matchSeqs(chatId: string, q: ParsedQuery, cap?: number): Promise<{ seqs: number[]; total: number; fuzzy: boolean }>;
  ranges(chatId: string): Promise<[number, number][]>;
  coverage(): Promise<Record<string, number>>;
  stats(): Promise<CoreStats & { diskBytes: number }>;
  /** Erases every persisted byte of the index. */
  wipe(): Promise<void>;
  /** Drops the key and all decrypted data (the worker is terminated). */
  close(): Promise<void>;
}

export type Req = { id: number; op: keyof IndexClient; args: unknown[] };
export type Res = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: string; message: string };
export type { Hit };
