import { signal } from '@preact/signals';
import { EngineError } from '../engine';
import { eraseThisDevice } from './erase';
import { lsGet, lsSet } from './storage';
import { unlock } from './state';

/** Set after registration: App shows the one-time "Protect this app" step once (never on later launches, never blocking). */
export const askLock = signal(false);
/** localStorage flag: the one-time "Protect this app" step was answered (either way) and is never offered again. */
export const LOCK_ASKED_KEY = 'lock-asked';
export const lockAsked = (): boolean => !!lsGet(LOCK_ASKED_KEY);
/** Ends the step for good. */
export function finishAskLock(): void {
  lsSet(LOCK_ASKED_KEY, '1');
  askLock.value = false;
}

export interface LockFailure {
  /** 'wrong': a counted wrong attempt; 'throttled': refused without trying (too many wrong attempts) */
  kind: 'wrong' | 'throttled';
  /** absolute ms epoch of the next allowed attempt; 0 = none */
  until: number;
  failures: number;
}

/** Maps a lock error to the UI's view of it. A 10th wrong attempt with "erase after 10" on starts the erase flow here. Other errors: null. */
export function lockFailure(e: unknown): LockFailure | null {
  if (!(e instanceof EngineError)) return null;
  const d = e.data ?? {};
  if (e.code === 'LOCK_THROTTLED') return { kind: 'throttled', until: Number(d.until) || 0, failures: Number(d.failures) || 0 };
  if (e.code === 'WRONG_PASSPHRASE') {
    if (d.erase === true) void eraseThisDevice();
    return { kind: 'wrong', until: Number(d.nextAllowedAt) || 0, failures: Number(d.failures) || 0 };
  }
  return null;
}

/** Unlock with the passphrase or PIN: `null` = unlocked, otherwise why not. Other errors propagate. */
export async function tryUnlock(secret: string): Promise<LockFailure | null> {
  try {
    await unlock(secret);
    return null;
  } catch (e) {
    const f = lockFailure(e);
    if (!f) throw e;
    return f;
  }
}

/** "m:ss" (or "h:mm:ss" from one hour) for a countdown. */
export function formatWait(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
