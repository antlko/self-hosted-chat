/** At-rest scan helpers shared by atrest.test.ts and the erase test: deep plaintext search and a raw IndexedDB dump. */
function bytesContain(hay: Uint8Array, needle: string): boolean {
  const n = new TextEncoder().encode(needle);
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

/** Deep scan of any structured-cloneable value for a plaintext marker (strings, bytes, keys of objects, Maps). */
export function leaks(v: unknown, marker: string, seen = new Set<unknown>()): boolean {
  if (typeof v === 'string') return v.includes(marker);
  if (v instanceof Uint8Array) return bytesContain(v, marker);
  if (!v || typeof v !== 'object' || seen.has(v)) return false;
  seen.add(v);
  if (v instanceof Map) return [...v].some(([k, x]) => leaks(k, marker, seen) || leaks(x, marker, seen));
  if (Array.isArray(v)) return v.some((x) => leaks(x, marker, seen));
  return Object.entries(v).some(([k, x]) => k.includes(marker) || leaks(x, marker, seen));
}

export async function dumpIdb(factory: IDBFactory, name: string): Promise<unknown[]> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(name);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const out: unknown[] = [];
  for (const t of Array.from(db.objectStoreNames)) {
    out.push(await new Promise((res, rej) => {
      const r = db.transaction(t).objectStore(t).getAll();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  db.close();
  return out;
}

