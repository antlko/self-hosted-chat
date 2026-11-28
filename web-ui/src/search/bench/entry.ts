/** Benchmark entry (bundled by scripts/bench-search.mjs; runs in Node with memory storage or in Chromium with real IndexedDB + WebCrypto). */
import { IndexCore, type IndexDoc } from '../core';
import { parseQuery } from '../query';
import { deriveIndexKey, webCryptoSealer } from '../sealer';
import { MemoryIndexStorage, type IndexStorage, deleteIdbIndex, openIdbIndexStorage } from '../storage';
import { Corpus } from './corpus';

export interface BenchOpts {
  n: number;
  chats: number;
  storage: 'idb' | 'memory';
  /** Documents per addDocs call (a backfill page). */
  batch: number;
  queries: number;
  maxHeapBytes?: number;
  log: (s: string) => void;
  heap?: () => number | undefined;
  gc?: () => void;
}

const pct = (a: number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : 0;
};
const r1 = (x: number): number => Math.round(x * 10) / 10;

export async function runBench(o: BenchOpts) {
  const log = o.log;
  const t00 = performance.now();
  const corpus = new Corpus({ chats: o.chats });
  log(`corpus vocabulary ready in ${r1(performance.now() - t00)} ms`);
  o.gc?.();
  const heapBase = o.heap?.() ?? 0;
  let heapPeak = heapBase;
  let retainedPeak = heapBase;
  const retained = (): void => {
    o.gc?.();
    const h = o.heap?.();
    if (h !== undefined && h > retainedPeak) retainedPeak = h;
  };
  const sampleHeap = (): void => {
    const h = o.heap?.();
    if (h !== undefined && h > heapPeak) heapPeak = h;
  };

  let storage: IndexStorage;
  if (o.storage === 'idb') {
    await deleteIdbIndex();
    storage = await openIdbIndexStorage();
  } else storage = new MemoryIndexStorage();
  const key = await deriveIndexKey(new Uint8Array(32).fill(7));
  const sealer = webCryptoSealer(key);
  const now = Date.now();
  const core = new IndexCore({ storage, sealer, maxHeapBytes: o.maxHeapBytes ?? 60 * 1024 * 1024, now: () => now, yieldFn: () => new Promise((r) => setTimeout(r, 0)) });
  await core.load();

  // chat sizes: skewed
  const weights = Array.from({ length: o.chats }, (_, i) => 1 / Math.pow(i + 1, 0.8));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const totals = weights.map((w) => Math.max(10, Math.round((w / wsum) * o.n)));
  const span = 3 * 365 * 24 * 3600 * 1000;
  const next = totals.map((t) => t); // backfill goes newest -> oldest, round robin pages
  let produced = 0;
  let buildMs = 0;
  let genMs = 0;
  const t0 = performance.now();
  let lastLog = t0;
  while (produced < o.n) {
    let progressed = false;
    for (let c = 0; c < o.chats && produced < o.n; c++) {
      if (next[c]! <= 0) continue;
      const g0 = performance.now();
      const docs: IndexDoc[] = [];
      for (let i = 0; i < o.batch && next[c]! > 0 && produced + docs.length < o.n; i++) {
        const seq = next[c]!--;
        docs.push({ chatId: `chat-${c}`, seq, ts: now - span + (seq / totals[c]!) * span, text: corpus.message(c) });
      }
      genMs += performance.now() - g0;
      const b0 = performance.now();
      await core.addDocs(docs);
      buildMs += performance.now() - b0;
      produced += docs.length;
      progressed = true;
      sampleHeap();
      if (performance.now() - lastLog > 15000) {
        retained();
        lastLog = performance.now();
        const s = core.stats();
        log(`  ${produced} docs  ${Math.round(produced / (buildMs / 1000))} msgs/s (index only)  segs=${s.segments.length} mem=${(s.memtableBytes / 1048576).toFixed(1)}MB heap=${o.heap ? ((o.heap()! - heapBase) / 1048576).toFixed(0) : '?'}MB`);
      }
    }
    if (!progressed) break;
  }
  retained();
  const f0 = performance.now();
  await core.flush();
  await core.compact();
  buildMs += performance.now() - f0;
  const compactMs = performance.now() - f0;
  const st = core.stats();
  const disk = core.diskBytes();
  const buildSec = buildMs / 1000;
  log(`built ${produced} docs: index time ${r1(buildSec)} s (${Math.round(produced / buildSec)} msgs/s), final compaction ${r1(compactMs)} ms, wall ${r1((performance.now() - t0) / 1000)} s (corpus gen ${r1(genMs / 1000)} s)`);
  log(`segments: ${st.segments.map((s) => `L${s.level}:${s.chunks}ch/${s.terms}t/${s.postings}p`).join(' ')}`);
  log(`disk (sealed chunks): ${r1(disk / 1048576)} MB  = ${r1((disk / produced))} B/msg; terms(sum over segs)=${st.segments.reduce((a, s) => a + s.terms, 0)} postings=${st.segments.reduce((a, s) => a + s.postings, 0)}`);

  // ---- queries: fresh core (cold caches, like a new session) -----------------------------------------
  core.close();
  o.gc?.();
  const core2 = new IndexCore({ storage, sealer, maxHeapBytes: o.maxHeapBytes ?? 60 * 1024 * 1024, now: () => now });
  const l0 = performance.now();
  await core2.load();
  const loadMs = performance.now() - l0;
  log(`reload (open sealed state): ${r1(loadMs)} ms`);
  const qs = corpus.queries(o.queries);
  const run = async (label: string) => {
    const byKind = new Map<string, number[]>();
    const all: number[] = [];
    let totalHits = 0;
    for (const q of qs) {
      const t = performance.now();
      const r = await core2.search(parseQuery(q.text), { limit: 50 });
      const dt = performance.now() - t;
      totalHits += r.total;
      all.push(dt);
      byKind.set(q.kind, [...(byKind.get(q.kind) ?? []), dt]);
      sampleHeap();
    }
    log(`${label}: n=${all.length} p50=${r1(pct(all, 50))} ms p95=${r1(pct(all, 95))} ms p99=${r1(pct(all, 99))} ms max=${r1(Math.max(...all))} ms (avg hits ${Math.round(totalHits / all.length)})`);
    const kinds: Record<string, { p50: number; p95: number }> = {};
    for (const [k, v] of byKind) {
      kinds[k] = { p50: r1(pct(v, 50)), p95: r1(pct(v, 95)) };
    }
    log('   by kind: ' + Object.entries(kinds).map(([k, v]) => `${k} ${v.p50}/${v.p95}`).join('  '));
    return { p50: r1(pct(all, 50)), p95: r1(pct(all, 95)), p99: r1(pct(all, 99)), max: r1(Math.max(...all)), kinds };
  };
  retained();
  const cold = await run('search cold (first pass, empty chunk cache)');
  const warm = await run('search warm (second pass)');
  // in-chat
  const chat = [] as number[];
  for (let i = 0; i < 100; i++) {
    const q = qs[i % qs.length]!;
    const t = performance.now();
    await core2.matchSeqs(`chat-${i % Math.min(20, o.chats)}`, parseQuery(q.text));
    chat.push(performance.now() - t);
  }
  log(`in-chat matchSeqs: p50=${r1(pct(chat, 50))} ms p95=${r1(pct(chat, 95))} ms`);
  // worst single-term: the most common words (rank 1-3 per language) as prefix and exact
  const worst: number[] = [];
  for (const l of ['en', 'ru', 'uk'] as const) {
    for (const w of corpus.vocab[l].slice(0, 3)) {
      for (const txt of [w + ' ', w.slice(0, 2)]) {
        const t = performance.now();
        await core2.search(parseQuery(txt), { limit: 50 });
        worst.push(performance.now() - t);
      }
    }
  }
  log(`worst case (most frequent words, exact+2-char prefix): p50=${r1(pct(worst, 50))} ms max=${r1(Math.max(...worst))} ms`);
  // queries WHILE a full compaction runs (time-sliced merge)
  const duringCompact: number[] = [];
  {
    let done = false;
    const m = core2.compact(true).then(() => (done = true));
    const t0c = performance.now();
    let qi = 0;
    while (!done) {
      const t = performance.now();
      await core2.search(parseQuery(qs[qi++ % qs.length]!.text), { limit: 50 });
      duringCompact.push(performance.now() - t);
      await new Promise((r) => setTimeout(r, 5));
    }
    await m;
    log(`queries DURING full compaction (${r1(performance.now() - t0c)} ms of merging, n=${duringCompact.length}): p50=${r1(pct(duringCompact, 50))} ms p95=${r1(pct(duringCompact, 95))} ms max=${r1(Math.max(...duringCompact))} ms`);
  }
  const s2 = core2.stats();
  retained();
  o.gc?.();
  const heapAfter = o.heap?.();
  log(`accounted working set: cache ${r1(s2.cacheBytes / 1048576)} MB, memtable ${r1(s2.memtableBytes / 1048576)} MB, peak accounted ${r1(s2.peakAccountedBytes / 1048576)} MB (budget ${r1(s2.workingSetBudget / 1048576)} MB)`);
  if (o.heap) log(`JS heap RETAINED (after forced GC) peak over baseline: ${r1((retainedPeak - heapBase) / 1048576)} MB; raw peak incl. garbage ${r1((heapPeak - heapBase) / 1048576)} MB`);
  if (o.heap) log(`JS heap: baseline ${r1(heapBase / 1048576)} MB, peak during build+query ${r1(heapPeak / 1048576)} MB (delta ${r1((heapPeak - heapBase) / 1048576)} MB), after GC ${r1((heapAfter ?? 0) / 1048576)} MB`);
  let est: number | undefined;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) est = (await navigator.storage.estimate()).usage;
  return { n: produced, buildSec: r1(buildSec), msgsPerSec: Math.round(produced / buildSec), diskMB: r1(disk / 1048576), bytesPerMsg: r1(disk / produced), cold, warm, compactingP95: r1(pct(duringCompact, 95)), compactingMax: r1(Math.max(...duringCompact)), chatP95: r1(pct(chat, 95)), worstMax: r1(Math.max(...worst)), loadMs: r1(loadMs), heapDeltaMB: o.heap ? r1((heapPeak - heapBase) / 1048576) : null, retainedDeltaMB: o.heap ? r1((retainedPeak - heapBase) / 1048576) : null, storageUsageMB: est ? r1(est / 1048576) : null, segments: st.segments.length, terms: st.segments.reduce((a, s) => a + s.terms, 0) };
}

export { hmacBuckets, inMemory } from './alt';
export { runBackfillBench } from './backfill';
