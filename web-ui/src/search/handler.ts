/** Runs an IndexClient over a core: used by the Worker entry and by the in-process client (tests, no-Worker fallback). */
import { IndexCore, type IndexDoc, type SearchOptions } from './core';

/** Cross-tab exclusive section: Web Lock when available (shared by every tab/worker of the account), else none. */
export function webLockExclusive(name: string | undefined): (<T>(fn: () => Promise<T>) => Promise<T>) | undefined {
  const locks = (globalThis as { navigator?: { locks?: { request: (n: string, o: { mode: string }, cb: () => Promise<unknown>) => Promise<unknown> } } }).navigator?.locks;
  if (!name || !locks) return undefined;
  return <T>(fn: () => Promise<T>) => locks.request(name, { mode: 'exclusive' }, fn) as Promise<T>;
}
import type { IndexClient } from './protocol';
import type { ParsedQuery } from './query';
import { IndexError, webCryptoSealer } from './sealer';
import { type IndexStorage, openIdbIndexStorage } from './storage';

export function createHandler(openStorage: () => Promise<IndexStorage> = () => openIdbIndexStorage(), now?: () => number): IndexClient {
  let core: IndexCore | null = null;
  let storage: IndexStorage | null = null;
  const c = (): IndexCore => {
    if (!core) throw new IndexError('LOCKED', 'index is not open');
    return core;
  };
  return {
    async init(key, o) {
      core?.close();
      storage?.close();
      storage = await openStorage();
      const sealer = webCryptoSealer(key);
      let reset = false;
      const mk = (): IndexCore => new IndexCore({ storage: storage!, sealer, maxHeapBytes: o?.maxHeapBytes, now, exclusive: webLockExclusive(o?.lockName), seenGen: o?.seenGen });
      core = mk();
      try {
        await core.load();
      } catch (e) {
        if (!(e instanceof IndexError) || (e.code !== 'WRONG_KEY' && e.code !== 'CORRUPT')) throw e;
        // also reached for undecodable state (truncated / non-JSON / wrong shape), rollbacks (generation below the last seen one)
        // sealed under another key (account was wiped / re-created) or damaged: start over
        // keep the sealed master key blob: only the index (chunks + state) is thrown away
        await storage.clearIndex();
        core = mk();
        await core.load();
        reset = true;
      }
      return { reset, docs: core.stats().docs, gen: core.generation };
    },
    addDocs: (docs: IndexDoc[]) => c().addDocs(docs),
    remove: (chatId, seq) => c().remove(chatId, seq),
    removeChat: (chatId, upTo) => c().removeChat(chatId, upTo),
    update: (doc) => c().update(doc),
    async flush() {
      await c().flush();
      return c().generation;
    },
    search: (q: ParsedQuery, o?: SearchOptions) => c().search(q, o),
    matchSeqs: (chatId, q, cap) => c().matchSeqs(chatId, q, cap),
    async ranges(chatId) {
      return c().ranges(chatId);
    },
    async coverage() {
      return c().coverage();
    },
    async stats() {
      return { ...c().stats(), diskBytes: c().diskBytes() };
    },
    async wipe() {
      if (core) await core.wipe();
      else {
        const s = await openStorage();
        await s.clear();
        s.close();
      }
    },
    async close() {
      core?.close();
      core = null;
      storage?.close();
      storage = null;
    },
  };
}
