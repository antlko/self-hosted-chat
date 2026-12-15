/**
 * "Delete for everyone" also asks the server to drop the encrypted blobs of the deleted message (only the uploader may: DELETE /api/media/{id}?msg=deleted).
 * Best effort and retry-safe: the ids (random UUIDs, no keys) wait in localStorage until the server answers; 204 / 404 (already gone, or not ours) end it,
 * anything else (offline, 5xx, rate limit) keeps the id for the next start / `online` event. Entries older than a week are dropped (the server purge catches up).
 */
import { effect } from '@preact/signals';
import { boot } from '../../app/state';

const KEY = 'chat.blobDeletes';
const MAX_AGE = 7 * 24 * 3600 * 1000;
const MAX_ENTRIES = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Entry = { id: string; at: number };

function load(): Entry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((e): e is Entry => !!e && typeof (e as Entry).id === 'string' && UUID.test((e as Entry).id) && typeof (e as Entry).at === 'number') : [];
  } catch {
    return [];
  }
}
function save(list: Entry[]): void {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_ENTRIES)));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the one attempt in flight is all we get */
  }
}

let running: Promise<void> | null = null;
/** Tries every waiting id once; safe to call any time (calls overlap into one run). Never throws. */
export function flushBlobDeletes(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const now = Date.now();
    const done = new Set<string>(); // answered (or too old): leave the list
    for (const e of load()) {
      if (now - e.at > MAX_AGE) {
        done.add(e.id);
        continue;
      }
      try {
        const r = await fetch(`/api/media/${e.id}?msg=deleted`, { method: 'DELETE', credentials: 'same-origin', signal: AbortSignal.timeout(15_000) });
        if (r.status === 204 || r.status === 404) done.add(e.id);
      } catch {
        /* offline: stays */
      }
    }
    save(load().filter((e) => !done.has(e.id))); // re-read: ids queued while this run was in flight stay
  })().finally(() => {
    running = null;
  });
  return running;
}
/** Remembers the ids and tries right away (not awaited by the UI). */
export function queueBlobDeletes(ids: string[]): void {
  const have = load();
  const add = [...new Set(ids)].filter((id) => UUID.test(id) && !have.some((e) => e.id === id));
  if (add.length) save([...have, ...add.map((id) => ({ id, at: Date.now() }))]);
  // a run already in flight may have read the list before this id was added: follow it with one more run
  void (running ? running.then(() => flushBlobDeletes()) : flushBlobDeletes());
}

let bound = false;
effect(() => {
  if (boot.value !== 'ready' || bound) return;
  bound = true;
  void flushBlobDeletes();
  addEventListener('online', () => void flushBlobDeletes());
});
