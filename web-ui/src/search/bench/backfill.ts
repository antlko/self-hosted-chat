/** Benchmark of the REAL backfill path: SearchService + inline client + real IndexedDB, flushEveryDocs as in the app. */
import { createInlineClient } from '../client';
import { type MsgLite, SearchService, type TextSource } from '../service';
import { type IndexStorage, deleteIdbIndex, openIdbIndexStorage } from '../storage';
import { Corpus } from './corpus';

const pct = (a: number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10 : 0;
};

export async function runBackfillBench(o: { n: number; chats: number; flushEveryDocs: number; pageSize: number; log: (s: string) => void; heap?: () => number | undefined; gc?: () => void }) {
  const log = o.log;
  const corpus = new Corpus({ chats: o.chats });
  const weights = Array.from({ length: o.chats }, (_, i) => 1 / Math.pow(i + 1, 0.8));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const totals = weights.map((w) => Math.max(10, Math.round((w / wsum) * o.n)));
  const now = Date.now();
  const span = 3 * 365 * 24 * 3600 * 1000;
  const source: TextSource = {
    chats: () => totals.map((_, i) => `chat-${i}`),
    async page(chatId, before, n) {
      const c = Number(chatId.slice(5));
      const hi = before === null ? totals[c]! : Math.min(before - 1, totals[c]!);
      const lo = Math.max(1, hi - n + 1);
      const messages: MsgLite[] = [];
      for (let seq = lo; seq <= hi; seq++) messages.push({ seq, ts: now - span + (seq / totals[c]!) * span, text: corpus.message(c), ok: true, outgoing: false, senderUserId: 'u' });
      return { messages, hasMore: lo > 1 };
    },
    async get() {
      return undefined;
    },
    onStored: () => () => undefined,
  };
  await deleteIdbIndex();
  const raw = await openIdbIndexStorage();
  let commits = 0;
  let states = 0;
  let chunkBytes = 0;
  let stateBytes = 0;
  let maxState = 0;
  const counted: IndexStorage = {
    ...raw,
    async commit(ops) {
      commits++;
      for (const c of ops.putChunks ?? []) chunkBytes += c.blob.length;
      if (ops.state) {
        states++;
        stateBytes += ops.state.length;
        maxState = Math.max(maxState, ops.state.length);
      }
      return raw.commit(ops);
    },
  };
  const svc = new SearchService({
    source,
    sealMaster: async (p) => Uint8Array.from([1, ...p]),
    openMaster: async (b) => b.slice(1),
    openMeta: () => openIdbIndexStorage(),
    createClient: () => createInlineClient(async () => counted, () => now),
    deleteDatabase: () => deleteIdbIndex(),
    idle: () => new Promise((r) => setTimeout(r, 0)),
    pageSize: o.pageSize,
    flushEveryDocs: o.flushEveryDocs,
  });
  o.gc?.();
  const heap0 = o.heap?.() ?? 0;
  let peak = heap0;
  const qs = corpus.queries(60);
  const during: number[] = [];
  const t0 = performance.now();
  await svc.start();
  const sampler = setInterval(async () => {
    if (svc.state.value !== 'ready') return;
    const t = performance.now();
    try {
      await svc.search(qs[during.length % qs.length]!.text, { limit: 50 });
      during.push(performance.now() - t);
    } catch {
      /* ignore */
    }
    const h = o.heap?.();
    if (h !== undefined && h > peak) peak = h;
  }, 400);
  await new Promise<void>((res) => {
    const iv = setInterval(() => {
      if (svc.progress.value.value === null && svc.indexed.value > 5 && performance.now() - t0 > 1000) {
        // backfill finished when no progress and flushed; check a stable doc count
        clearInterval(iv);
        res();
      }
    }, 500);
  });
  clearInterval(sampler);
  await svc.flushNow();
  const sec = (performance.now() - t0) / 1000;
  const st = await svc.stats();
  log(`backfill of ${o.n} messages (flushEvery=${o.flushEveryDocs}, page=${o.pageSize}): ${sec.toFixed(1)} s = ${Math.round(o.n / sec)} msg/s wall`);
  log(`  IDB transactions=${commits} state writes=${states} state avg=${Math.round(stateBytes / Math.max(1, states) / 1024)} KB max=${Math.round(maxState / 1024)} KB, total state bytes ${(stateBytes / 1048576).toFixed(1)} MB; chunk bytes written ${(chunkBytes / 1048576).toFixed(1)} MB (final index ${((st?.diskBytes ?? 0) / 1048576).toFixed(1)} MB -> write amplification x${(chunkBytes / Math.max(1, st?.diskBytes ?? 1)).toFixed(1)} chunks, x${((chunkBytes + stateBytes) / Math.max(1, st?.diskBytes ?? 1)).toFixed(1)} incl. state)`);
  log(`  segments at end: ${st?.segments.length}; query latency while backfilling (n=${during.length}): p50=${pct(during, 50)} p95=${pct(during, 95)} max=${pct(during, 100)} ms; heap peak over baseline ${((peak - heap0) / 1048576).toFixed(0)} MB`);
  return { n: o.n, sec: Math.round(sec * 10) / 10, commits, states, stateAvgKB: Math.round(stateBytes / Math.max(1, states) / 1024), stateTotalMB: Math.round(stateBytes / 104857.6) / 10, chunkBytesMB: Math.round(chunkBytes / 104857.6) / 10, finalMB: Math.round((st?.diskBytes ?? 0) / 104857.6) / 10, duringP95: pct(during, 95), duringMax: pct(during, 100) };
}
