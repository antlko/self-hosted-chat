/** Spike alternatives measured against the chosen design (docs/SEARCH.md): (b0) HMAC-keyed records + prefix buckets, (c) in-memory MiniSearch-style index. */
import { Writer } from '../codec';
import { termFreqs } from '../tokenizer';
import { Corpus } from './corpus';

const r1 = (x: number): number => Math.round(x * 10) / 10;
const idb = <T>(r: IDBRequest<T>): Promise<T> => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));

export async function hmacBuckets(n: number, prefixMax: number, log: (s: string) => void) {
  const corpus = new Corpus({ chats: 50 });
  const hk = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(3), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const ak = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(4), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const te = new TextEncoder();
  const hcache = new Map<string, string>();
  const hmac = async (s: string): Promise<string> => {
    const c = hcache.get(s);
    if (c) return c;
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hk, te.encode(s)));
    let out = '';
    for (let i = 0; i < 8; i++) out += String.fromCharCode(sig[i]!);
    hcache.set(s, out);
    return out;
  };
  indexedDB.deleteDatabase('alt-hmac');
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const o = indexedDB.open('alt-hmac', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('p');
    o.onsuccess = () => res(o.result);
    o.onerror = () => rej(o.error);
  });
  const seal = async (aad: string, p: Uint8Array): Promise<Uint8Array> => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) as BufferSource }, ak, p as BufferSource));
    const o = new Uint8Array(12 + ct.length);
    o.set(iv);
    o.set(ct, 12);
    return o;
  };
  const open = async (aad: string, b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) as BufferSource, additionalData: te.encode(aad) as BufferSource }, ak, b.subarray(12) as BufferSource));
  const BATCH = 5000; // docs per memtable flush (a smaller memtable than the LSM's because every touched key is rewritten)
  const t0 = performance.now();
  let hmacMs = 0;
  let ioMs = 0;
  for (let b0 = 0; b0 < n; b0 += BATCH) {
    const mem = new Map<string, number[]>();
    for (let i = b0; i < Math.min(n, b0 + BATCH); i++) {
      const { terms } = termFreqs(corpus.message(i % 50));
      for (const term of terms.keys()) {
        const chars = [...term];
        const keys = ['t|' + term];
        for (let l = 2; l <= Math.min(prefixMax, chars.length - 1); l++) keys.push('p|' + chars.slice(0, l).join(''));
        for (const k of keys) {
          let a = mem.get(k);
          if (!a) mem.set(k, (a = []));
          if (a[a.length - 1] !== i) a.push(i);
        }
      }
    }
    const h0 = performance.now();
    const entries: [string, number[]][] = [];
    for (const [k, v] of mem) entries.push([await hmac(k), v]);
    hmacMs += performance.now() - h0;
    const i0 = performance.now();
    const tx = db.transaction('p');
    const olds = await Promise.all(entries.map(([k]) => idb(tx.objectStore('p').get(k)) as Promise<Uint8Array | undefined>));
    const puts: [string, Uint8Array][] = [];
    for (let j = 0; j < entries.length; j++) {
      const [k, docs] = entries[j]!;
      const w2 = new Writer(docs.length * 2 + 8);
      let prev = 0;
      for (const d of docs) {
        w2.varint(d - prev);
        prev = d;
      }
      const old = olds[j] ? await open(k, olds[j]!) : new Uint8Array(0);
      const merged = new Uint8Array(old.length + w2.len);
      merged.set(old);
      merged.set(w2.buf.subarray(0, w2.len), old.length);
      puts.push([k, await seal(k, merged)]);
    }
    const wtx = db.transaction('p', 'readwrite');
    for (const [k, v] of puts) wtx.objectStore('p').put(v, k);
    await new Promise((res) => (wtx.oncomplete = res));
    ioMs += performance.now() - i0;
  }
  const total = performance.now() - t0;
  const all = await idb(db.transaction('p').objectStore('p').getAll());
  const keysTotal = all.length;
  const bytes = (all as Uint8Array[]).reduce((a, b) => a + b.length, 0) + keysTotal * 8;
  const res = { design: `hmac records + prefix buckets 2..${prefixMax}`, n, sec: r1(total / 1000), msgsPerSec: Math.round(n / (total / 1000)), hmacSec: r1(hmacMs / 1000), ioSec: r1(ioMs / 1000), records: keysTotal, sealedMB: r1(bytes / 1048576), bytesPerMsg: r1(bytes / n) };
  log(JSON.stringify(res));
  return res;
}

/** MiniSearch-style: Map<term, Map<docId, tf>> over the recent window; heap measured by the caller. */
export async function inMemory(n: number, log: (s: string) => void, heap?: () => number | undefined, gc?: () => void) {
  const corpus = new Corpus({ chats: 50 });
  gc?.();
  const h0 = heap?.() ?? 0;
  const idx = new Map<string, Map<number, number>>();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const { terms } = termFreqs(corpus.message(i % 50));
    for (const [t, tf] of terms) {
      let m = idx.get(t);
      if (!m) idx.set(t, (m = new Map()));
      m.set(i, tf);
    }
  }
  const sec = (performance.now() - t0) / 1000;
  gc?.();
  const h1 = heap?.() ?? 0;
  // sealed snapshot size (postings varint + terms) and its reload cost
  const w = new Writer(1 << 20);
  for (const [t, m] of idx) {
    const tb = new TextEncoder().encode(t);
    w.varint(tb.length);
    w.bytes(tb);
    w.varint(m.size);
    let last = 0;
    for (const [d, tf] of m) {
      w.varint(d - last);
      w.byte(tf);
      last = d;
    }
  }
  const snap = w.len;
  const q0 = performance.now();
  let hits = 0;
  for (let i = 0; i < 200; i++) {
    const p = [...idx.keys()][(i * 7919) % idx.size]!.slice(0, 3);
    for (const [t, m] of idx) if (t.startsWith(p)) hits += m.size; // linear prefix scan (MiniSearch uses a radix tree; this is the unoptimised bound)
    if (i > 5) break;
  }
  void hits;
  const res = { design: 'in-memory Map index (MiniSearch-style)', n, buildSec: r1(sec), msgsPerSec: Math.round(n / sec), heapMB: r1((h1 - h0) / 1048576), terms: idx.size, sealedSnapshotMB: r1(snap / 1048576), prefixScanMs: r1((performance.now() - q0) / 7) };
  log(JSON.stringify(res));
  return res;
}
