/**
 * Worker-backed DecryptBackend. The job (chain state, trusted identity key, envelopes) is structured-cloned into a module worker that runs the
 * same `runDecryptJob`; the result is cloned back and applied by the caller on the main thread, so cursors, acks and persistence do not change.
 *
 * Split: NO CryptoKey crosses the boundary. A job only carries bytes (the at-rest LDK stays on the main thread; the engine decrypts the stored
 * chain blob before building the job), so the worker needs just WebCrypto (ECDSA verify, HKDF, AES-GCM), which the job imports itself.
 *
 * Safety net: any transport failure (cannot construct, `error`, `messageerror`, timeout) terminates the worker and re-runs the SAME job inline.
 * The job input is never mutated (the worker works on a clone, the main-thread inline run deserializes the original state), and a failed worker's
 * late result is dropped with the worker, so chain state is consumed exactly once. After a failure the worker stays off for `retryAfterMs`.
 */
import { type DecryptBackend, type DecryptJob, type DecryptResult, inlineDecryptBackend } from './decrypt';
import type { DecryptReply, DecryptRequest } from './decrypt-worker-core';

export interface WorkerLike {
  postMessage(message: DecryptRequest): void;
  terminate(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessageerror: ((ev: unknown) => void) | null;
}

export interface WorkerDecryptOptions {
  create: () => WorkerLike;
  /** Where a failed or skipped job runs. Default: inline on the main thread. */
  fallback?: DecryptBackend;
  /** Jobs with fewer messages than this run inline: a worker round trip is not worth it for live messages. Default 8. */
  minItems?: number;
  /** Per-job deadline. Default: 15 s + 50 ms per message. */
  timeoutMs?: (items: number) => number;
  /** The worker is terminated after this long without a job, which also drops anything it might still hold. Default 20 s. */
  idleMs?: number;
  /** After a transport failure the worker is not tried again for this long. Default 5 min. */
  retryAfterMs?: number;
  now?: () => number;
  /** Diagnostics only (never contains key material). */
  onFallback?: (reason: 'unavailable' | 'error' | 'timeout' | 'terminated' | 'bad-reply' | 'job-error') => void;
}

export interface WorkerDecryptBackend extends DecryptBackend {
  terminate(): void;
  /** 'idle' no worker running right now; 'worker' a worker exists; 'off' disabled after a failure. */
  readonly mode: 'idle' | 'worker' | 'off';
}

const itemCount = (job: DecryptJob): number => job.groups.reduce((n, g) => n + g.items.length, 0);

export function createWorkerDecryptBackend(opts: WorkerDecryptOptions): WorkerDecryptBackend {
  const fallback = opts.fallback ?? inlineDecryptBackend;
  const minItems = opts.minItems ?? 8;
  const timeoutMs = opts.timeoutMs ?? ((n: number) => 15_000 + 50 * n);
  const idleMs = opts.idleMs ?? 20_000;
  const retryAfterMs = opts.retryAfterMs ?? 5 * 60_000;
  const now = opts.now ?? Date.now;

  type Pending = { resolve: (r: DecryptResult) => void; reject: (e: Error & { reason: string }) => void; timer: ReturnType<typeof setTimeout>; groups: number };
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  let offUntil = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const fail = (reason: string): Error & { reason: string } => Object.assign(new Error(`decrypt worker: ${reason}`), { reason });

  function kill(reason: string): void {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    const w = worker;
    worker = null;
    if (w) {
      w.onmessage = w.onerror = w.onmessageerror = null;
      try {
        w.terminate();
      } catch {
        /* already gone */
      }
    }
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) {
      clearTimeout(p.timer);
      p.reject(fail(reason));
    }
  }

  function armIdle(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (pending.size === 0) kill('idle');
      else armIdle();
    }, idleMs);
  }

  function ensure(): WorkerLike {
    if (worker) return worker;
    const w = opts.create();
    w.onmessage = (ev) => {
      const r = ev.data as DecryptReply | null;
      const p = r && typeof r.id === 'number' ? pending.get(r.id) : undefined;
      if (!r || !p) return; // a reply of a job that already timed out or was abandoned
      pending.delete(r.id);
      clearTimeout(p.timer);
      if (r.ok && r.result && Array.isArray(r.result.groups) && r.result.groups.length === p.groups) p.resolve(r.result);
      else if (r.ok) {
        p.reject(fail('bad-reply'));
        kill('bad-reply'); // a worker that answers nonsense is not trusted with the rest
      } else p.reject(fail('job-error'));
    };
    // A worker-level error (script failed to load, crashed, blocked by CSP) is a transport failure: everything in flight re-runs inline.
    w.onerror = () => kill('error');
    w.onmessageerror = () => kill('error');
    worker = w;
    return w;
  }

  function viaWorker(job: DecryptJob, items: number): Promise<DecryptResult> {
    return new Promise<DecryptResult>((resolve, reject) => {
      let w: WorkerLike;
      try {
        w = ensure();
      } catch {
        reject(fail('unavailable'));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => kill('timeout'), timeoutMs(items));
      pending.set(id, { resolve, reject, timer, groups: job.groups.length });
      armIdle();
      try {
        w.postMessage({ id, job }); // structured clone: the caller's job (and its chain state) is untouched
      } catch {
        pending.delete(id);
        clearTimeout(timer);
        kill('error');
        reject(fail('error'));
      }
    });
  }

  return {
    get mode() {
      return worker ? 'worker' : now() < offUntil ? 'off' : 'idle';
    },
    terminate: () => kill('terminated'),
    async decryptBatch(job: DecryptJob): Promise<DecryptResult> {
      const items = itemCount(job);
      if (items < minItems) return fallback.decryptBatch(job);
      if (now() < offUntil) return fallback.decryptBatch(job);
      try {
        return await viaWorker(job, items);
      } catch (e) {
        const reason = (e as { reason?: string }).reason ?? 'error';
        // A job-level error is about the data, not the worker: the inline run raises the very same error as it always did.
        if (reason !== 'job-error' && reason !== 'terminated' && reason !== 'idle') offUntil = now() + retryAfterMs;
        opts.onFallback?.(reason as 'error');
        return fallback.decryptBatch(job);
      }
    },
  };
}
