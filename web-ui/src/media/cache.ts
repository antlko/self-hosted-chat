/**
 * Bounded LRU of decrypted media as object URLs. Eviction revokes the URL. Entries that are retained (mounted <img>/<audio>) are
 * skipped while the cache is only slightly over budget; a hard cap of 2x still evicts them (the element keeps its already decoded image).
 * Loads are deduplicated per id. Only decrypted blobs live here, in memory; nothing is persisted.
 */
export interface CacheEnv {
  makeUrl(b: Blob): string;
  revoke(url: string): void;
}

interface Entry {
  url: string;
  bytes: number;
  refs: number;
}

export class MediaCache {
  private m = new Map<string, Entry>(); // insertion order = recency (oldest first)
  private inflight = new Map<string, Promise<string>>();
  private bytes = 0;
  constructor(
    private readonly o: { maxBytes: number; maxEntries: number; env?: CacheEnv },
  ) {}
  private get env(): CacheEnv {
    return this.o.env ?? { makeUrl: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) };
  }

  get size(): number {
    return this.m.size;
  }
  get totalBytes(): number {
    return this.bytes;
  }
  has(id: string): boolean {
    return this.m.has(id);
  }
  /** Cached URL (marks it recently used). */
  get(id: string): string | undefined {
    const e = this.m.get(id);
    if (!e) return undefined;
    this.m.delete(id);
    this.m.set(id, e);
    return e.url;
  }
  retain(id: string): void {
    const e = this.m.get(id);
    if (e) e.refs++;
  }
  release(id: string): void {
    const e = this.m.get(id);
    if (e && e.refs > 0) e.refs--;
  }
  /** Stores a blob (e.g. the sender's own processed photo) and returns its URL. */
  put(id: string, blob: Blob): string {
    const old = this.m.get(id);
    if (old) return this.get(id)!;
    const url = this.env.makeUrl(blob);
    this.m.set(id, { url, bytes: blob.size, refs: 0 });
    this.bytes += blob.size;
    this.evict(id);
    return url;
  }
  /** Cached URL, or runs `loader` once for concurrent callers. */
  load(id: string, loader: () => Promise<Blob>): Promise<string> {
    const hit = this.get(id);
    if (hit) return Promise.resolve(hit);
    let p = this.inflight.get(id);
    if (!p) {
      p = loader()
        .then((b) => this.put(id, b))
        .finally(() => this.inflight.delete(id));
      this.inflight.set(id, p);
    }
    return p;
  }
  delete(id: string): void {
    const e = this.m.get(id);
    if (!e) return;
    this.env.revoke(e.url);
    this.bytes -= e.bytes;
    this.m.delete(id);
  }
  clear(): void {
    for (const id of [...this.m.keys()]) this.delete(id);
  }

  private over(factor: number): boolean {
    return this.bytes > this.o.maxBytes * factor || this.m.size > this.o.maxEntries * factor;
  }
  private evict(keep: string): void {
    for (const factor of [1, 2]) {
      for (const [id, e] of this.m) {
        if (!this.over(factor)) return;
        if (id === keep || (factor === 1 && e.refs > 0)) continue;
        this.delete(id);
      }
    }
  }
}

/** Budget by device class: weak phones get a smaller cache. */
export function defaultBudget(): { maxBytes: number; maxEntries: number } {
  const mem = (typeof navigator !== 'undefined' && (navigator as { deviceMemory?: number }).deviceMemory) || 4;
  return mem <= 2 ? { maxBytes: 24 * 1024 * 1024, maxEntries: 40 } : { maxBytes: 96 * 1024 * 1024, maxEntries: 120 };
}

export const mediaCache = new MediaCache(defaultBudget());

/** Other per-media in-memory caches (e.g. decoded voice PCM) register here so a deleted message leaves nothing behind. */
export const purgeHooks = new Set<(mediaId: string) => void>();
/** The message that referenced `mediaId` was deleted: drop the decrypted blob / object URL and every derived cache. */
export function purgeMedia(mediaId: string): void {
  mediaCache.delete(mediaId);
  for (const h of purgeHooks) h(mediaId);
}
