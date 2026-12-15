/**
 * "Erase this device": everything this origin keeps in the browser goes away, and the app restarts as a first run.
 *
 * Crash safety: before anything is deleted a "wipe-pending" marker is written to localStorage AND as an IndexedDB tombstone database.
 * Both are removed as the very last step, only after every other database was confirmed deleted. If the tab dies half way, the next
 * launch sees a marker and finishes the wipe before it renders anything (finishPendingWipe, called from main.tsx).
 */
import { mediaCache } from '../media/cache';
import { DB_NAME as SEARCH_DB } from '../search/storage';
import { suppressUpdateReload } from '../pwa/register';
import { engine } from './state';

export const WIPE_KEY = 'wipe-pending';
/** The engine part (hooks + server revoke) may take this long at most before the local wipe goes ahead anyway. */
const ENGINE_WIPE_CAP_MS = 12_000;
export const TOMBSTONE_DB = 'wipe-pending';
/** Used when indexedDB.databases() is missing (older Firefox): the app's own databases. */
const KNOWN_DBS = ['chat', 'hw', 'chat-pwa', SEARCH_DB, 'wallpaper', 'chatcolor', 'pins', 'cards', 'callinfo'];

type RegLike = { unregister(): Promise<boolean>; pushManager?: { getSubscription(): Promise<{ unsubscribe(): Promise<boolean> } | null> } };
export interface WipeEnv {
  idb?: IDBFactory;
  ls?: Storage;
  ss?: Storage;
  caches?: Pick<CacheStorage, 'keys' | 'delete'>;
  registrations?: () => Promise<readonly RegLike[]>;
  clearMedia?: () => void;
  doc?: { title: string };
  badge?: () => Promise<void> | void;
  /** how long a deleteDatabase may stay blocked before the wipe is reported unfinished (default 3000 ms) */
  blockedMs?: number;
}

function defaults(): WipeEnv {
  const g = globalThis as Record<string, unknown>;
  const safe = <T>(f: () => T): T | undefined => {
    try {
      return f();
    } catch {
      return undefined;
    }
  };
  return {
    idb: safe(() => indexedDB),
    ls: safe(() => localStorage),
    ss: safe(() => sessionStorage),
    caches: safe(() => caches),
    // the push subscription is only queried when notifications were granted: nothing can exist otherwise
    registrations: async () => {
      if (!navigator.serviceWorker) return [];
      const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
      return (await navigator.serviceWorker.getRegistrations()).map((r) => (granted ? r : { unregister: () => r.unregister() }));
    },
    clearMedia: () => mediaCache.clear(),
    doc: typeof document === 'undefined' ? undefined : document,
    badge: () => (g.navigator as { clearAppBadge?: () => Promise<void> } | undefined)?.clearAppBadge?.(),
  };
}

const swallow = async (f: () => unknown): Promise<void> => {
  try {
    await f();
  } catch {
    /* every step is best effort; the marker keeps the wipe retryable */
  }
};

function openTombstone(idb: IDBFactory): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = idb.open(TOMBSTONE_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('t');
    r.onsuccess = () => {
      r.result.close();
      resolve();
    };
    r.onerror = () => reject(r.error ?? new Error('tombstone failed'));
  });
}

async function tombstoneExists(idb: IDBFactory): Promise<boolean> {
  if (typeof idb.databases === 'function') return (await idb.databases()).some((d) => d.name === TOMBSTONE_DB);
  return new Promise((resolve) => {
    const r = idb.open(TOMBSTONE_DB);
    let existed = true;
    r.onupgradeneeded = () => {
      existed = false;
      r.transaction?.abort(); // do not create it
    };
    r.onsuccess = () => {
      r.result.close();
      resolve(existed);
    };
    r.onerror = () => resolve(false);
  });
}

function deleteDb(idb: IDBFactory, name: string, blockedMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const end = (v: boolean): void => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const r = idb.deleteDatabase(name);
    r.onsuccess = () => end(true);
    r.onerror = () => end(false);
    r.onblocked = () => setTimeout(() => end(false), blockedMs); // still queued: success may arrive first
  });
}

/** Writes the wipe-pending marker (localStorage + IndexedDB tombstone). Throws only when neither could be written. */
export async function markWipePending(env: WipeEnv = defaults()): Promise<void> {
  let ok = false;
  try {
    env.ls?.setItem(WIPE_KEY, '1');
    ok = !!env.ls;
  } catch {
    /* storage blocked */
  }
  try {
    if (env.idb) {
      await openTombstone(env.idb);
      ok = true;
    }
  } catch {
    /* fall back to the other marker */
  }
  if (!ok) throw new Error('cannot write wipe marker');
}

export async function isWipePending(env: WipeEnv = defaults()): Promise<boolean> {
  try {
    if (env.ls?.getItem(WIPE_KEY)) return true;
  } catch {
    /* ignore */
  }
  try {
    return env.idb ? await tombstoneExists(env.idb) : false;
  } catch {
    return false;
  }
}

/**
 * The local half of the wipe (everything the engine does not own). Idempotent. Returns true when every database is gone and the markers
 * were removed; false leaves the markers in place so the next launch tries again.
 */
export async function wipeLocalData(env: WipeEnv = defaults()): Promise<boolean> {
  await swallow(() => env.clearMedia?.());
  await swallow(() => {
    if (env.doc) env.doc.title = 'Chat';
  });
  await swallow(() => env.badge?.());
  await swallow(async () => {
    for (const reg of await (env.registrations?.() ?? [])) {
      await swallow(async () => (await reg.pushManager?.getSubscription())?.unsubscribe());
      await swallow(() => reg.unregister());
    }
  });
  await swallow(async () => {
    if (!env.caches) return;
    for (const k of await env.caches.keys()) await swallow(() => env.caches!.delete(k));
  });
  await swallow(() => env.ss?.clear());
  await swallow(() => {
    if (!env.ls) return;
    const keys = Array.from({ length: env.ls.length }, (_, i) => env.ls!.key(i)!).filter((k) => k !== WIPE_KEY);
    for (const k of keys) env.ls.removeItem(k);
  });
  let ok = true;
  const idb = env.idb;
  if (idb) {
    let names = KNOWN_DBS;
    if (typeof idb.databases === 'function') {
      const listed = await idb.databases().then((l) => l.map((d) => d.name ?? ''), () => [] as string[]);
      names = [...new Set([...listed, ...KNOWN_DBS])];
    }
    for (const n of names.filter((x) => x && x !== TOMBSTONE_DB)) ok = (await deleteDb(idb, n, env.blockedMs ?? 3000)) && ok;
    if (ok) ok = await deleteDb(idb, TOMBSTONE_DB, env.blockedMs ?? 3000);
  }
  if (ok) {
    try {
      env.ls?.removeItem(WIPE_KEY);
    } catch {
      ok = false;
    }
  }
  return ok;
}

/** sessionStorage key for a one-line note the first-run screen shows once after an erase (an i18n key suffix, set AFTER the wipe). */
export const ERASE_NOTE_KEY = 'erase-note';

/**
 * Settings -> Sign out / lock screen / account-gone screen. Never throws; ends in a full reload at `to` (default '/': a fresh first run).
 * `to` may carry a setup/invite link (`/setup#token`) so a link the user already opened is not lost. `note` is shown once on the first-run screen.
 */
export async function eraseThisDevice(opts: { to?: string; note?: string } = {}): Promise<void> {
  suppressUpdateReload(); // unregistering the worker fires controllerchange, which would reload the page mid-wipe
  const env = defaults();
  await swallow(() => markWipePending(env));
  // push unsubscribe + search index (onWipe hooks), server revoke (4 s max), store clear. Capped: the local wipe below runs regardless.
  await swallow(() => Promise.race([engine.logoutAndWipe(), new Promise<void>((r) => setTimeout(r, ENGINE_WIPE_CAP_MS))]));
  await swallow(() => wipeLocalData(env));
  if (opts.note) await swallow(() => env.ss?.setItem(ERASE_NOTE_KEY, opts.note!));
  location.replace(opts.to ?? '/');
}

/**
 * Deletes the account on the server (works while locked), then erases this device.
 * 'deleted' erases. 'no-session' (the server no longer accepts this device) erases too, with a one-time note that the server account was not removed.
 * 'last-admin' and 'offline' (unreachable, 5xx, 429...) erase NOTHING: the caller shows why and offers a retry or `signOutKeepingAccount()`.
 */
export async function deleteAccountAndErase(): Promise<'last-admin' | 'offline' | undefined> {
  const r = await engine.deleteAccount();
  if (r === 'last-admin' || r === 'offline') return r;
  await eraseThisDevice(r === 'deleted' ? {} : { note: 'serverKept' });
  return undefined;
}

/** "Sign out anyway" after a failed deletion: erase this device, leave the server account as it is and say so once on the first-run screen. */
export function signOutKeepingAccount(): Promise<void> {
  return eraseThisDevice({ note: 'serverKept' });
}

/** Called before the first render: completes a wipe that was interrupted. Also tries the server revoke again (best effort, 3 s). */
export async function finishPendingWipe(): Promise<boolean> {
  const env = defaults();
  if (!(await isWipePending(env))) return false;
  await swallow(async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    try {
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin', signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  });
  await wipeLocalData(env);
  return true;
}
