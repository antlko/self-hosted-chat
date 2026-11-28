/** Persistent side of the index: opaque sealed blobs only. Nothing here ever sees plaintext. */
export interface CommitOps {
  putChunks?: { seg: number; n: number; blob: Uint8Array }[];
  deleteSegs?: number[];
  state?: Uint8Array;
}

export interface IndexStorage {
  getState(): Promise<Uint8Array | undefined>;
  getMeta(key: string): Promise<Uint8Array | undefined>;
  putMeta(key: string, blob: Uint8Array): Promise<void>;
  getChunks(refs: { seg: number; n: number }[]): Promise<(Uint8Array | undefined)[]>;
  /** One atomic transaction. */
  commit(ops: CommitOps): Promise<void>;
  listChunks(): Promise<{ seg: number; n: number }[]>;
  /** Wipes everything. */
  clear(): Promise<void>;
  /** Drops the index data (all chunks + the state blob) but KEEPS the sealed 'master' key blob. */
  clearIndex(): Promise<void>;
  close(): void;
}

export class MemoryIndexStorage implements IndexStorage {
  meta = new Map<string, Uint8Array>();
  chunks = new Map<string, Uint8Array>();
  closed = false;
  private k = (seg: number, n: number): string => `${seg}:${n}`;
  async getState() {
    return this.meta.get('state');
  }
  async getMeta(key: string) {
    return this.meta.get(key);
  }
  async putMeta(key: string, blob: Uint8Array) {
    this.meta.set(key, blob);
  }
  async getChunks(refs: { seg: number; n: number }[]) {
    return refs.map((r) => this.chunks.get(this.k(r.seg, r.n)));
  }
  async commit(ops: CommitOps) {
    for (const c of ops.putChunks ?? []) this.chunks.set(this.k(c.seg, c.n), c.blob);
    for (const s of ops.deleteSegs ?? []) for (const key of [...this.chunks.keys()]) if (key.startsWith(`${s}:`)) this.chunks.delete(key);
    if (ops.state) this.meta.set('state', ops.state);
  }
  async listChunks() {
    return [...this.chunks.keys()].map((k) => {
      const [seg, n] = k.split(':').map(Number);
      return { seg: seg!, n: n! };
    });
  }
  async clear() {
    this.meta.clear();
    this.chunks.clear();
  }
  async clearIndex() {
    this.meta.delete('state');
    this.chunks.clear();
  }
  close() {
    this.closed = true;
  }
  /** Raw bytes for the at-rest scan in tests. */
  dump(): Uint8Array[] {
    return [...this.meta.values(), ...this.chunks.values()];
  }
}

export const DB_NAME = 'chat-search';

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error('aborted'));
  });

export function openIdbIndexStorage(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IndexStorage> {
  return new Promise((resolve, reject) => {
    const open = factory.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('meta');
      db.createObjectStore('chunks');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      resolve({
        async getState() {
          return (await req(db.transaction('meta').objectStore('meta').get('state'))) as Uint8Array | undefined;
        },
        async getMeta(key) {
          return (await req(db.transaction('meta').objectStore('meta').get(key))) as Uint8Array | undefined;
        },
        async putMeta(key, blob) {
          const tx = db.transaction('meta', 'readwrite');
          tx.objectStore('meta').put(blob, key);
          await done(tx);
        },
        async getChunks(refs) {
          if (!refs.length) return [];
          const tx = db.transaction('chunks');
          const st = tx.objectStore('chunks');
          return Promise.all(refs.map((r) => req(st.get([r.seg, r.n])) as Promise<Uint8Array | undefined>));
        },
        async commit(ops) {
          const tx = db.transaction(['meta', 'chunks'], 'readwrite');
          const cs = tx.objectStore('chunks');
          for (const c of ops.putChunks ?? []) cs.put(c.blob, [c.seg, c.n]);
          for (const s of ops.deleteSegs ?? []) cs.delete(IDBKeyRange.bound([s, 0], [s, Infinity]));
          if (ops.state) tx.objectStore('meta').put(ops.state, 'state');
          await done(tx);
        },
        async listChunks() {
          const keys = (await req(db.transaction('chunks').objectStore('chunks').getAllKeys())) as [number, number][];
          return keys.map(([seg, n]) => ({ seg, n }));
        },
        async clear() {
          const tx = db.transaction(['meta', 'chunks'], 'readwrite');
          tx.objectStore('meta').clear();
          tx.objectStore('chunks').clear();
          await done(tx);
        },
        async clearIndex() {
          const tx = db.transaction(['meta', 'chunks'], 'readwrite');
          tx.objectStore('meta').delete('state');
          tx.objectStore('chunks').clear();
          await done(tx);
        },
        close() {
          db.close();
        },
      });
    };
  });
}

/**
 * Deletes the whole database and resolves only when it is really gone. A `blocked` request (another connection still open, e.g. the
 * worker) is waited on and retried; `onversionchange` handlers close our own connections. Gives up (false) after ~10 s.
 */
export async function deleteIdbIndex(factory: IDBFactory = indexedDB, name = DB_NAME, retryMs = 250): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      const r = factory.deleteDatabase(name);
      const finish = (v: boolean): void => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      r.onsuccess = () => finish(true);
      r.onerror = () => finish(false);
      r.onblocked = () => setTimeout(() => finish(false), retryMs); // still pending: retry with a fresh request after the grace period
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
