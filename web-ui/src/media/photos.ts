/** Sequential photo processing for the UI: worker (OffscreenCanvas) when available, main-thread canvas otherwise. */
import { MAX_ALBUM } from '../engine/body';
import { ImageError, type PhotoResult, processPhoto } from './image';
import { canvasBackend } from './imageBackends';

export { MAX_ALBUM };

export type Processed = { ok: true; result: PhotoResult } | { ok: false; reason: 'undecodable' | 'too_large' };

let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;
let idleTimer = 0;
/** Jobs that were posted to the worker and have not answered yet. The idle timer only runs while this is 0. */
let inflight = 0;
/** Settles (rejects) every job that waits for the current worker: it is gone. */
const pending = new Set<() => void>();
const IDLE_MS = 20_000;

/** The page enforces Trusted Types for scripts: a same-origin bundled worker URL goes through a pass-through policy. */
function workerUrl(u: URL): string {
  const tt = (globalThis as unknown as { trustedTypes?: { createPolicy(n: string, o: { createScriptURL(s: string): string }): { createScriptURL(s: string): string } } }).trustedTypes;
  if (!tt) return u.href;
  const policy = tt.createPolicy('media-worker', { createScriptURL: (s) => (new URL(s, location.href).origin === location.origin ? s : '') });
  return policy.createScriptURL(u.href);
}

function killWorker(): void {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
  for (const fail of [...pending]) fail(); // a job must never wait for a worker that no longer exists
}

/** Give the memory back between photo sessions: only when nothing is in flight (a slow photo must not lose its worker). */
function armIdle(): void {
  clearTimeout(idleTimer);
  if (!worker || inflight > 0) return;
  idleTimer = window.setTimeout(() => {
    if (inflight === 0) killWorker();
  }, IDLE_MS);
}

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  if (!worker) {
    try {
      worker = new Worker(workerUrl(new URL('./image.worker.ts', import.meta.url)), { type: 'module' });
    } catch {
      workerBroken = true;
      return null;
    }
  }
  clearTimeout(idleTimer);
  return worker;
}

function viaWorker(w: Worker, file: Blob): Promise<PhotoResult> {
  const id = ++seq;
  inflight++;
  clearTimeout(idleTimer);
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', on);
      w.removeEventListener('error', onErr);
      pending.delete(fail);
      inflight--;
      armIdle();
    };
    const fail = () => {
      done();
      reject(new Error('worker'));
    };
    const on = (e: MessageEvent<{ id: number; ok?: PhotoResult; err?: string }>) => {
      if (e.data.id !== id) return;
      done();
      if (e.data.ok) resolve(e.data.ok);
      else reject(new ImageError(e.data.err === 'too_large' ? 'too_large' : 'undecodable'));
    };
    const onErr = () => {
      workerBroken = true;
      killWorker(); // rejects this job and every other one waiting for the same worker
    };
    pending.add(fail);
    w.addEventListener('message', on);
    w.addEventListener('error', onErr);
    try {
      w.postMessage({ id, file });
    } catch {
      fail(); // e.g. DataCloneError: nothing is in flight, the idle timer must still run; the caller falls back to the main thread
    }
  });
}

/** Process one photo; never throws. */
export async function processOne(file: Blob): Promise<Processed> {
  const w = getWorker();
  try {
    if (w) {
      try {
        return { ok: true, result: await viaWorker(w, file) };
      } catch (e) {
        if (e instanceof ImageError) throw e;
        // worker died: fall through to the main thread
      }
    }
    return { ok: true, result: await processPhoto(file, canvasBackend()) };
  } catch (e) {
    return { ok: false, reason: e instanceof ImageError && e.code === 'too_large' ? 'too_large' : 'undecodable' };
  }
}

/** Sequential (one decoded image alive at a time); `onEach` fires as soon as a photo is ready. Honors cancellation between photos. */
export async function processAll(files: Blob[], onEach: (i: number, r: Processed) => void, signal?: AbortSignal, process: (f: Blob) => Promise<Processed> = processOne): Promise<void> {
  for (let i = 0; i < Math.min(files.length, MAX_ALBUM); i++) {
    if (signal?.aborted) return;
    onEach(i, await process(files[i]!));
  }
}
