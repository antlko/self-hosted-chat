/** Persisted wrong-attempt throttle of the app lock (both passphrase and PIN). Not secret: counters and a time. */
export interface LockState {
  /** consecutive wrong attempts (counted BEFORE the key derivation runs) */
  failures: number;
  /** absolute ms epoch: no attempt before this */
  nextAllowedAt: number;
  /** ms epoch of the last attempt: the monotonic guard against a clock set backwards */
  lastAttemptAt: number;
  /** "Erase this device after 10 wrong attempts" (default off) */
  eraseAfter10: boolean;
}

export const ERASE_AFTER = 10;
export const ZERO_LOCK_STATE: LockState = { failures: 0, nextAllowedAt: 0, lastAttemptAt: 0, eraseAfter10: false };

/** Delay applied after the n-th consecutive wrong attempt: none up to 4, then 30 s, 1 min, 5 min, 15 min, 1 h (cap). */
export function delayAfter(failures: number): number {
  if (failures < 5) return 0;
  const table = [30_000, 60_000, 5 * 60_000, 15 * 60_000];
  return table[failures - 5] ?? 3_600_000;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function parseLockState(v: unknown): LockState | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  return { failures: Math.floor(num(o.failures)), nextAllowedAt: num(o.nextAllowedAt), lastAttemptAt: num(o.lastAttemptAt), eraseAfter10: o.eraseAfter10 === true };
}

/** Two copies (IndexedDB, localStorage): the HIGHER value wins, so clearing one store does not reset the throttle. */
export function mergeLockStates(a: LockState | undefined, b: LockState | undefined): LockState {
  const x = a ?? ZERO_LOCK_STATE;
  const y = b ?? ZERO_LOCK_STATE;
  return {
    failures: Math.max(x.failures, y.failures),
    nextAllowedAt: Math.max(x.nextAllowedAt, y.nextAllowedAt),
    // NOT the higher of the two: whoever can write localStorage could inflate it and make `now` jump past `nextAllowedAt` (no wait at all). The IndexedDB copy is the authority; the mirror only counts when IndexedDB has nothing.
    lastAttemptAt: a ? x.lastAttemptAt : y.lastAttemptAt,
    eraseAfter10: x.eraseAfter10 || y.eraseAfter10,
  };
}

/** Where the mirror copy lives (localStorage in the app; injectable for tests and non-browser hosts). */
export interface LockMirror {
  get(): string | null;
  set(v: string): void;
}
export const LOCK_MIRROR_KEY = 'lock-throttle';

export function browserMirror(): LockMirror | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
  } catch {
    return undefined;
  }
  const guard = <T>(f: () => T, d: T): T => {
    try {
      return f();
    } catch {
      return d;
    }
  };
  return { get: () => guard(() => localStorage.getItem(LOCK_MIRROR_KEY), null), set: (v) => guard(() => localStorage.setItem(LOCK_MIRROR_KEY, v), undefined) };
}
