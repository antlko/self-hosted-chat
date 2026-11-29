/**
 * Exclusive per-account engine lock (multi-tab safety). Only the holder may seal, send, ack or do key work.
 * Providers: Web Locks (production; required on iOS 16.4+/Android 7+ with updated browsers) and MemoryLocks (tests).
 * Without Web Locks the engine is 'unsupported' (read-only) unless `allowUnlockedSingleTab` is set.
 */
export interface LockHandle {
  release(): void;
  /** Called if the lock is lost (stolen/revoked). After it fires the holder must stop sealing/sending at once. */
  onLost(cb: () => void): void;
}

export interface LockProvider {
  readonly mode: 'webLocks' | 'memory' | 'none';
  /** Take the lock now or return null (never waits). */
  tryAcquire(name: string): Promise<LockHandle | null>;
  /** Resolves when the lock is acquired (queued); resolves null if aborted. */
  waitAcquire(name: string, signal: AbortSignal): Promise<LockHandle | null>;
  /** Takes the lock away from its current holder (whose `onLost` fires) and resolves with the thief's handle. Null if impossible (no locking at all). */
  steal(name: string): Promise<LockHandle | null>;
}

export interface WebLocksLike {
  request(name: string, opts: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<unknown>): Promise<unknown>;
}

export class WebLocksProvider implements LockProvider {
  readonly mode = 'webLocks' as const;
  constructor(private readonly locks: WebLocksLike) {}
  private handle(release: () => void): { h: LockHandle; lost: () => void } {
    const cbs: (() => void)[] = [];
    let done = false;
    return {
      h: {
        release: () => {
          done = true;
          release();
        },
        onLost: (cb) => void cbs.push(cb),
      },
      lost: () => {
        if (!done) for (const cb of cbs) cb();
      },
    };
  }
  tryAcquire(name: string): Promise<LockHandle | null> {
    return new Promise((resolve) => {
      let lost = () => {};
      void this.locks
        .request(name, { ifAvailable: true }, async (lock) => {
          if (!lock) return resolve(null);
          await new Promise<void>((release) => {
            const x = this.handle(release);
            lost = x.lost;
            resolve(x.h);
          });
        })
        .catch(() => lost()); // stolen: the held request rejects
    }).then((h) => h as LockHandle | null);
  }
  waitAcquire(name: string, signal: AbortSignal): Promise<LockHandle | null> {
    return new Promise((resolve) => {
      let lost = () => {};
      let got = false;
      void this.locks
        .request(name, { signal }, async () => {
          await new Promise<void>((release) => {
            const x = this.handle(release);
            lost = x.lost;
            got = true;
            resolve(x.h);
          });
        })
        .catch(() => (got ? lost() : resolve(null)));
    });
  }
  steal(name: string): Promise<LockHandle | null> {
    return new Promise((resolve) => {
      let lost = () => {};
      let got = false;
      void this.locks
        .request(name, { steal: true }, async () => {
          await new Promise<void>((release) => {
            const x = this.handle(release);
            lost = x.lost;
            got = true;
            resolve(x.h);
          });
        })
        .catch(() => (got ? lost() : resolve(null))); // stolen from us in turn, or the browser refused
    });
  }
}

/** In-process lock registry: tests simulate two tabs by sharing one instance. */
export class MemoryLocks implements LockProvider {
  readonly mode = 'memory' as const;
  private readonly held = new Map<string, { lost: (() => void)[] }>();
  private readonly waiters = new Map<string, (() => void)[]>();
  private take(name: string): LockHandle {
    const rec = { lost: [] as (() => void)[] };
    this.held.set(name, rec);
    return {
      release: () => {
        if (this.held.get(name) !== rec) return;
        this.held.delete(name);
        this.waiters.get(name)?.shift()?.();
      },
      onLost: (cb) => void rec.lost.push(cb),
    };
  }
  /** Test hook: the lock is stolen from its holder by someone else (like `steal`); returns the thief's handle. */
  revoke(name: string): LockHandle {
    const prev = this.held.get(name);
    const thief = this.take(name);
    for (const cb of prev?.lost ?? []) cb();
    return thief;
  }
  async steal(name: string): Promise<LockHandle | null> {
    return this.revoke(name);
  }
  async tryAcquire(name: string): Promise<LockHandle | null> {
    return this.held.has(name) ? null : this.take(name);
  }
  waitAcquire(name: string, signal: AbortSignal): Promise<LockHandle | null> {
    return new Promise((resolve) => {
      const go = () => resolve(this.take(name));
      if (!this.held.has(name)) return go();
      const q = this.waiters.get(name) ?? [];
      q.push(go);
      this.waiters.set(name, q);
      signal.addEventListener('abort', () => {
        const i = q.indexOf(go);
        if (i >= 0) q.splice(i, 1);
        resolve(null);
      });
    });
  }
}

/** No coordination available: always "active". */
export const noLocks: LockProvider = {
  mode: 'none',
  tryAcquire: async () => ({ release: () => undefined, onLost: () => undefined }),
  waitAcquire: async () => ({ release: () => undefined, onLost: () => undefined }),
  steal: async () => ({ release: () => undefined, onLost: () => undefined }),
};

/** Web Locks if the browser has them, else null (engine becomes 'unsupported' unless allowUnlockedSingleTab). */
export function defaultLocks(): LockProvider | null {
  const nav = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator;
  return nav?.locks ? new WebLocksProvider(nav.locks) : null;
}
