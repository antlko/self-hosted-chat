import { IndexCore, type CoreOptions, type IndexDoc } from './core';
import { parseQuery } from './query';
import { deriveIndexKey, webCryptoSealer } from './sealer';
import { MemoryIndexStorage, type IndexStorage } from './storage';

export async function testSealer(seed = 1) {
  const master = new Uint8Array(32).fill(seed);
  return webCryptoSealer(await deriveIndexKey(master));
}

export async function makeCore(o: Partial<CoreOptions> & { seed?: number } = {}) {
  const storage = o.storage ?? new MemoryIndexStorage();
  const core = new IndexCore({ storage, sealer: o.sealer === undefined ? await testSealer(o.seed ?? 1) : o.sealer, yieldFn: async () => undefined, ...o });
  await core.load();
  return { core, storage: storage as MemoryIndexStorage & IndexStorage };
}

export const DAY = 24 * 3600 * 1000;
export const doc = (chatId: string, seq: number, text: string | null, ts = 1_700_000_000_000 + seq * 1000): IndexDoc => ({ chatId, seq, ts, text });
export const q = parseQuery;
export const seqs = (r: { hits: { chatId: string; seq: number }[] }): string[] => r.hits.map((h) => `${h.chatId}:${h.seq}`);
