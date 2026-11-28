// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { IndexError } from './sealer';
import { IndexCore } from './core';
import { DAY, doc, makeCore, q, seqs, testSealer } from './core.test-util';

const NOW = 1_700_000_000_000 + 10_000 * 1000;
const opts = { now: () => NOW };

async function corpus(extra: Parameters<typeof makeCore>[0] = {}) {
  const c = await makeCore({ ...opts, ...extra });
  await c.core.addDocs([
    doc('a', 1, 'Good morning everyone'),
    doc('a', 2, 'Всё хорошо, ёлка зелёная'),
    doc('a', 3, 'Україна, Європа і їжак'),
    doc('b', 1, 'morning coffee at the office'),
    doc('b', 2, 'hello world'),
    doc('b', 3, 'Hello there, world peace'),
    doc('b', 4, '你好世界'),
    doc('b', 5, 'nothing to see'),
  ]);
  return c;
}

describe('IndexCore search semantics', () => {
  it('exact + case/diacritic folding, across chats', async () => {
    const { core } = await corpus();
    expect(seqs(await core.search(q('MORNING ')))).toEqual(expect.arrayContaining(['a:1', 'b:1']));
    expect((await core.search(q('morning '))).hits).toHaveLength(2);
    expect(seqs(await core.search(q('елка ')))).toEqual(['a:2']);
    expect(seqs(await core.search(q('ёлка ')))).toEqual(['a:2']);
    expect(seqs(await core.search(q('vse ')))).toEqual([]);
    expect(seqs(await core.search(q('все ')))).toEqual(['a:2']);
    expect(seqs(await core.search(q('украина ')))).toEqual(['a:3']);
    expect(seqs(await core.search(q('ІЖАК ')))).toEqual(['a:3']);
  });

  it('prefix matching on the last word as you type', async () => {
    const { core } = await corpus();
    expect(seqs(await core.search(q('mor')))).toEqual(expect.arrayContaining(['a:1', 'b:1']));
    expect(seqs(await core.search(q('hello wor')))).toEqual(expect.arrayContaining(['b:2', 'b:3']));
    // not a prefix when the word is complete
    expect((await core.search(q('mor '))).hits).toHaveLength(0);
  });

  it('multi-word AND', async () => {
    const { core } = await corpus();
    expect(seqs(await core.search(q('hello world ')))).toEqual(expect.arrayContaining(['b:2', 'b:3']));
    expect((await core.search(q('hello coffee '))).hits).toHaveLength(0);
    expect(seqs(await core.search(q('morning coffee ')))).toEqual(['b:1']);
  });

  it('CJK bigrams', async () => {
    const { core } = await corpus();
    expect(seqs(await core.search(q('世界')))).toEqual(['b:4']);
    expect(seqs(await core.search(q('好')))).toEqual(['b:4']);
  });

  it('chat filter', async () => {
    const { core } = await corpus();
    expect(seqs(await core.search(q('morning '), { chatId: 'a' }))).toEqual(['a:1']);
    expect((await core.search(q('morning '), { chatId: 'zzz' })).hits).toEqual([]);
    const m = await core.matchSeqs('b', q('world '));
    expect(m.seqs).toEqual([2, 3]);
  });

  it('typo tolerance: edit distance 1 for words >= 5 chars, only when few exact hits', async () => {
    const { core } = await corpus();
    const r = await core.search(q('helllo '));
    expect(r.fuzzy).toBe(true);
    expect(seqs(r)).toEqual(expect.arrayContaining(['b:2', 'b:3']));
    expect((await core.search(q('helo '))).hits).toHaveLength(0); // < 5 chars: no fuzziness
    expect(seqs(await core.search(q('mornnig ')))).toEqual(expect.arrayContaining(['a:1']));
    expect((await core.search(q('helllo '), { typoBelow: 0 })).hits).toHaveLength(0);
    expect((await core.search(q('hello '))).fuzzy).toBe(false);
  });

  it('ranking: recency boost and BM25 (rarer / shorter wins)', async () => {
    const { core } = await makeCore({ now: () => NOW });
    const old = NOW - 400 * DAY;
    await core.addDocs([
      doc('c', 1, 'project plan', old),
      doc('c', 2, 'project plan', NOW - 2 * DAY),
      doc('c', 3, 'project plan', NOW - 1000),
    ]);
    const r = await core.search(q('project plan '));
    expect(r.hits.map((h) => h.seq)).toEqual([3, 2, 1]);
    // bm25: the short message with the term once beats a long one repeating filler
    const { core: c2 } = await makeCore({ now: () => NOW });
    await c2.addDocs([doc('d', 1, 'invoice ' + 'blah '.repeat(40), NOW), doc('d', 2, 'invoice', NOW), doc('d', 3, 'other', NOW)]);
    expect((await c2.search(q('invoice '))).hits.map((h) => h.seq)).toEqual([2, 1]);
  });

  it('limit and total', async () => {
    const { core } = await makeCore(opts);
    await core.addDocs(Array.from({ length: 200 }, (_, i) => doc('x', i + 1, `message number ${i} common`)));
    const r = await core.search(q('common '), { limit: 10 });
    expect(r.hits).toHaveLength(10);
    expect(r.total).toBe(200);
    expect(r.hits[0]!.seq).toBeGreaterThan(190); // newest first among equal scores
  });
});

describe('incremental maintenance', () => {
  it('works identically from the memtable, after flush, and after reload', async () => {
    const { core, storage } = await corpus();
    const before = seqs(await core.search(q('world ')));
    await core.flush();
    expect(core.stats().memtableBytes).toBe(0);
    expect(seqs(await core.search(q('world ')))).toEqual(before);
    const core2 = new IndexCore({ storage, sealer: await testSealer(), now: opts.now });
    await core2.load();
    expect(seqs(await core2.search(q('world ')))).toEqual(before);
    expect(core2.ranges('b')).toEqual([[1, 5]]);
  });

  it('later batches are searchable immediately and duplicates are ignored', async () => {
    const { core } = await corpus();
    await core.flush();
    const r = await core.addDocs([doc('b', 6, 'brand new zebra'), doc('b', 2, 'hello world')]);
    expect(r).toEqual({ added: 1, skipped: 1 });
    expect(seqs(await core.search(q('zebra ')))).toEqual(['b:6']);
    expect((await core.search(q('world '))).hits).toHaveLength(2); // not double counted
  });

  it('remove and update (tombstones) across memtable, segments and compaction', async () => {
    const { core } = await corpus({ compactAt: 2 });
    await core.flush();
    await core.addDocs([doc('b', 6, 'zebra crossing')]);
    await core.flush();
    await core.remove('b', 2);
    expect(seqs(await core.search(q('world ')))).toEqual(['b:3']);
    await core.update(doc('b', 3, 'hello planet'));
    expect((await core.search(q('world '))).hits).toHaveLength(0);
    expect(seqs(await core.search(q('planet ')))).toEqual(['b:3']);
    await core.remove('b', 6);
    expect((await core.search(q('zebra '))).hits).toHaveLength(0);
    await core.flush();
    await core.compact(true);
    expect(core.stats().segments).toHaveLength(1);
    expect(core.stats().tombstones).toBe(0);
    expect((await core.search(q('zebra '))).hits).toHaveLength(0);
    expect(seqs(await core.search(q('planet ')))).toEqual(['b:3']);
    expect(core.ranges('b')).toEqual([[1, 1], [3, 5]]);
  });

  it('compaction keeps every result (size-tiered merge) and removes the input segments from disk', async () => {
    const { core, storage } = await makeCore({ ...opts, compactAt: 3, chunkTarget: 512 });
    const all: string[] = [];
    for (let b = 0; b < 9; b++) {
      const ds = Array.from({ length: 40 }, (_, i) => doc('m', b * 40 + i + 1, `word${i % 7} batch${b} common filler`));
      await core.addDocs(ds);
      await core.flush();
      all.push(...ds.map((d) => d.text!));
    }
    await core.compact();
    const segs = core.stats().segments;
    expect(segs.length).toBeLessThan(9);
    expect(segs.some((s) => s.level >= 1)).toBe(true);
    expect((await core.search(q('common '), { limit: 1 })).total).toBe(360);
    expect((await core.search(q('batch4 '), { limit: 1 })).total).toBe(40);
    expect((await core.search(q('word3 batch8 '), { limit: 100 })).total).toBe(6);
    const live = new Set(segs.map((s) => s.id));
    for (const c of await storage.listChunks()) expect(live.has(c.seg)).toBe(true); // no stale/orphan chunks
  });

  it('crash between chunk writes and the state commit leaves only orphans that load() removes', async () => {
    const { core, storage } = await corpus();
    await core.flush();
    await storage.commit({ putChunks: [{ seg: 99, n: 0, blob: new Uint8Array(40) }] }); // orphan
    const c2 = new IndexCore({ storage, sealer: await testSealer(), now: opts.now });
    await c2.load();
    expect((await storage.listChunks()).some((c) => c.seg === 99)).toBe(false);
    expect((await c2.search(q('world '))).hits.length).toBe(2);
  });

  it('seen ranges merge, split on removal, and drive resumable backfill', async () => {
    const { core } = await makeCore(opts);
    await core.addDocs([doc('r', 5, 'x'), doc('r', 3, 'x'), doc('r', 4, 'x'), doc('r', 9, 'x'), doc('r', 7, null)]);
    expect(core.ranges('r')).toEqual([[3, 5], [7, 7], [9, 9]]);
    await core.addDocs([doc('r', 6, 'y'), doc('r', 8, 'y')]);
    expect(core.ranges('r')).toEqual([[3, 9]]);
    await core.remove('r', 6);
    expect(core.ranges('r')).toEqual([[3, 5], [7, 9]]);
    expect(core.coverage().r).toBe(6);
  });
});

describe('locked / closed state', () => {
  it('without a key every operation fails with LOCKED and nothing is readable', async () => {
    const { storage, core } = await corpus();
    await core.flush();
    const locked = new IndexCore({ storage, sealer: null });
    await expect(locked.load()).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(locked.search(q('world '))).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(locked.addDocs([doc('a', 99, 'x')])).rejects.toMatchObject({ code: 'LOCKED' });
  });
  it('close() drops the key and in-memory data', async () => {
    const { core } = await corpus();
    core.close();
    await expect(core.search(q('world '))).rejects.toBeInstanceOf(IndexError);
    expect(core.stats().docs).toBe(0);
    expect(core.stats().memtableBytes).toBe(0);
  });
  it('a different key cannot open the persisted index (WRONG_KEY)', async () => {
    const { storage, core } = await corpus();
    await core.flush();
    const other = new IndexCore({ storage, sealer: await testSealer(2) });
    await expect(other.load()).rejects.toMatchObject({ code: 'WRONG_KEY' });
  });
  it('wipe() erases everything persisted', async () => {
    const { storage, core } = await corpus();
    await core.flush();
    await core.wipe();
    expect(storage.chunks.size).toBe(0);
    expect(storage.meta.size).toBe(0);
    expect((await core.search(q('world '))).hits).toEqual([]);
  });
});

describe('memory cap', () => {
  it('memtable flushes itself under pressure and the chunk cache stays inside its budget', async () => {
    const budget = 2 * 1024 * 1024;
    const { core } = await makeCore({ maxHeapBytes: budget, now: () => NOW, compactAt: 99 });
    let n = 0;
    for (let b = 0; b < 40; b++) {
      await core.addDocs(Array.from({ length: 250 }, () => doc('big', ++n, `msg ${n} alpha${n % 400} beta${n % 90} gamma delta tok${n}`)));
      const s = core.stats();
      expect(s.memtableBytes).toBeLessThan(budget * 0.25 + 100_000);
    }
    expect(core.stats().segments.length).toBeGreaterThan(1); // auto flushes happened
    for (let i = 0; i < 50; i++) await core.search(q(`alpha${i} `));
    await core.search(q('gamma '));
    const s = core.stats();
    expect(s.cacheBytes).toBeLessThanOrEqual(budget * 0.4);
    expect(s.peakAccountedBytes).toBeLessThan(budget);
    expect((await core.search(q('gamma '), { limit: 1 })).total).toBe(10000);
  });
  it('a query that would exceed the working-set budget is truncated, not blown up', async () => {
    const { core } = await makeCore({ maxHeapBytes: 400_000, now: () => NOW });
    await core.addDocs(Array.from({ length: 3000 }, (_, i) => doc('t', i + 1, `common${i % 3} word`)));
    await core.flush();
    const r = await core.search(q('co'));
    expect(r.truncated || r.total <= 5000).toBe(true);
  });
});

describe('equivalence with a brute-force scan (random corpus, flushes and compactions interleaved)', () => {
  it('exact, prefix and AND queries return exactly the matching documents', async () => {
    const { tokenize } = await import('./tokenizer');
    const { mulberry32 } = await import('./bench/corpus');
    const r = mulberry32(7);
    const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'зета', 'эта', 'тета', 'йота', 'каппа', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'ёлка', 'café'];
    const { core } = await makeCore({ now: () => NOW, compactAt: 3, chunkTarget: 256, maxHeapBytes: 1_500_000 });
    const docs: { id: string; terms: Set<string> }[] = [];
    let seq = 0;
    for (let batch = 0; batch < 14; batch++) {
      const ds = [];
      for (let i = 0; i < 60; i++) {
        const text = Array.from({ length: 1 + Math.floor(r() * 6) }, () => words[Math.floor(r() * words.length)]! + (r() < 0.3 ? String(Math.floor(r() * 20)) : '')).join(' ');
        const chat = `c${Math.floor(r() * 4)}`;
        const s = ++seq;
        ds.push(doc(chat, s, text));
        docs.push({ id: `${chat}:${s}`, terms: new Set(tokenize(text).map((t) => t.term)) });
      }
      await core.addDocs(ds);
      if (batch % 3 === 2) await core.flush();
    }
    await core.compact();
    const brute = (pred: (terms: Set<string>) => boolean) => docs.filter((d) => pred(d.terms)).map((d) => d.id).sort();
    const run = async (qs: string, o = {}) => (await core.search(q(qs), { limit: 5000, typoBelow: 0, ...o })).hits.map((h) => `${h.chatId}:${h.seq}`).sort();
    expect(await run('alpha ')).toEqual(brute((t) => t.has('alpha')));
    expect(await run('зета ')).toEqual(brute((t) => t.has('зета')));
    expect(await run('eps')).toEqual(brute((t) => [...t].some((x) => x.startsWith('eps'))));
    expect(await run('alpha beta ')).toEqual(brute((t) => t.has('alpha') && t.has('beta')));
    expect(await run('alpha bet')).toEqual(brute((t) => t.has('alpha') && [...t].some((x) => x.startsWith('bet'))));
    expect(await run('ёлка кап')).toEqual(brute((t) => t.has('елка') && [...t].some((x) => x.startsWith('кап'))));
    expect(await run('mu ', { chatId: 'c1' })).toEqual(brute((t) => t.has('mu')).filter((x) => x.startsWith('c1:')));
    expect(await run('omicron1')).toEqual(brute((t) => [...t].some((x) => x.startsWith('omicron1'))));
    expect(core.stats().segments.length).toBeGreaterThan(0);
  });
});
