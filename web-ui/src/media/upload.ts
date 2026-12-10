/**
 * Encrypting, resumable uploader (docs/MEDIA.md). Segments of 16 chunks (~1 MiB of ciphertext) are POSTed in order; the server's temp
 * file length is the resume point. Encryption is deterministic for (key, nonce prefix, plaintext), so a resumed pass re-encrypts the
 * prefix only to recompute the whole-file digest, and sends nothing the server already has. Memory: one segment at a time.
 */
import { CHUNK_SIZE, encryptChunk } from '../crypto';
import { toB64u } from './b64';
import { MediaError, type MediaErrorCode } from './errors';
import { Sha256 } from './sha256';

export const SEGMENT_CHUNKS = 16;
/** Big files go in segments of ~7.5 MiB (the server caps a segment at 8 MiB): 5 GiB is then ~700 requests instead of 5000. */
export const BIG_SEGMENT_CHUNKS = 119;
/** Plaintext size from which a file is "big" (the server's MAX_UPLOAD_MB default); the real value comes from `GET /api/media/limits`. */
export const DEFAULT_SMALL_MAX = 100 * 1024 * 1024;
const TAG = 16;

export type UploadState = 'queued' | 'uploading' | 'waiting' | 'failed' | 'done' | 'canceled';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface UploadDeps {
  fetch: FetchFn;
  /** resolves after ms, or earlier when `wake()` is called (e.g. the browser went online); rejects never */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  random(): number;
  /** subscribe to "network is back" signals */
  onOnline(cb: () => void): () => void;
}

export const browserUploadDeps = (): UploadDeps => ({
  fetch: (u, i) => fetch(u, { credentials: 'same-origin', ...i }),
  sleep: (ms, signal) =>
    new Promise((res) => {
      const id = setTimeout(done, ms);
      function done() {
        clearTimeout(id);
        signal.removeEventListener('abort', done);
        res();
      }
      signal.addEventListener('abort', done, { once: true });
    }),
  random: Math.random,
  onOnline: (cb) => {
    addEventListener('online', cb);
    return () => removeEventListener('online', cb);
  },
});

export interface UploadParams {
  chatId: string;
  mediaId: string;
  key: Uint8Array;
  prefix: Uint8Array;
  blob: Blob;
  /** plaintext size above which the server treats a file as big (default 100 MiB) */
  bigFrom?: number;
}

export interface UploadResult {
  ctSha256: string;
  ctSize: number;
}

/** Ciphertext size for a plaintext size (the last chunk may be full; an empty file is one empty chunk). */
export function ciphertextSize(size: number): number {
  const n = Math.max(1, Math.ceil(size / CHUNK_SIZE));
  return size + n * TAG;
}

const retryDelay = (attempt: number, rnd: number): number => Math.round(Math.min(30_000, 500 * 2 ** Math.min(attempt, 10)) * (0.7 + rnd * 0.6));

export class UploadJob {
  state: UploadState = 'queued';
  /** ciphertext bytes the server confirmed */
  sent = 0;
  readonly total: number;
  /** segment length in chunks: bigger for big files (fewer requests, fewer fsyncs) */
  private readonly segChunks: number;
  result?: UploadResult;
  error?: MediaErrorCode;
  attempts = 0;
  /** consecutive 409 offset conflicts; a loop that cannot realign fails instead of spinning */
  private conflicts = 0;
  private ctl = new AbortController();
  private listeners = new Set<() => void>();
  private running = false;
  private offOnline?: () => void;
  private wake?: () => void;

  constructor(
    readonly p: UploadParams,
    private readonly d: UploadDeps,
  ) {
    this.total = ciphertextSize(p.blob.size);
    this.segChunks = p.blob.size > (p.bigFrom ?? DEFAULT_SMALL_MAX) ? BIG_SEGMENT_CHUNKS : SEGMENT_CHUNKS;
  }

  get progress(): number {
    return this.state === 'done' ? 1 : Math.min(1, this.sent / this.total);
  }
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private set(state: UploadState): void {
    this.state = state;
    for (const l of [...this.listeners]) l();
  }

  /** Starts (or restarts after `failed`). Resolves when the job reaches done / failed / canceled. */
  start(): Promise<UploadState> {
    if (this.state === 'done' || this.state === 'canceled') return Promise.resolve(this.state);
    if (this.running) return this.finished!;
    if (this.state === 'failed') this.error = undefined;
    this.running = true;
    this.finished = this.loop().finally(() => {
      this.running = false;
    });
    return this.finished;
  }
  private finished?: Promise<UploadState>;
  /** failed -> try again now */
  retry(): Promise<UploadState> {
    if (this.state === 'waiting') {
      this.wake?.();
      return this.finished ?? Promise.resolve(this.state);
    }
    return this.start();
  }

  cancel(): void {
    if (this.state === 'done' || this.state === 'canceled') return;
    this.ctl.abort();
    this.set('canceled');
    this.offOnline?.();
    // best effort: free the reserved quota; failure is harmless (orphan cleanup removes it after 24 h)
    void this.d.fetch(`/api/media/${this.p.mediaId}`, { method: 'DELETE' }).catch(() => undefined);
  }

  private isCanceled(): boolean {
    return this.ctl.signal.aborted;
  }

  private async loop(): Promise<UploadState> {
    for (;;) {
      if (this.isCanceled()) return 'canceled';
      this.set('uploading');
      try {
        this.result = await this.pass();
        this.sent = this.total;
        this.set('done');
        return 'done';
      } catch (e) {
        if (this.isCanceled()) return 'canceled';
        const me = e instanceof MediaError ? e : new MediaError('network', true);
        this.attempts++;
        if (!me.retryable) {
          this.error = me.code;
          this.set('failed');
          return 'failed';
        }
        this.error = me.code;
        this.set('waiting');
        await this.waitBeforeRetry();
      }
    }
  }

  private waitBeforeRetry(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const go = () => {
        if (settled) return;
        settled = true;
        this.offOnline?.();
        this.wake = undefined;
        resolve();
      };
      this.wake = go;
      this.offOnline = this.d.onOnline(go);
      void this.d.sleep(retryDelay(this.attempts, this.d.random()), this.ctl.signal).then(go);
    });
  }

  private url(offset: number): string {
    const q = new URLSearchParams({ id: this.p.mediaId, chat: this.p.chatId, total: String(this.total), offset: String(offset) });
    return `/api/media?${q}`;
  }

  private async serverReceived(): Promise<number> {
    const r = await this.req(() => this.d.fetch(`/api/media/${this.p.mediaId}/state`, { signal: this.ctl.signal }));
    if (r.status === 404) return 0;
    if (!r.ok) throw this.mapStatus(r.status, await errorCode(r));
    const j = (await r.json()) as { received?: number; complete?: boolean };
    return j.complete ? this.total : Math.max(0, Math.min(this.total, Math.floor(j.received ?? 0)));
  }

  private async req(f: () => Promise<Response>): Promise<Response> {
    try {
      return await f();
    } catch {
      throw new MediaError('network', true);
    }
  }

  private mapStatus(status: number, code: string): MediaError {
    if (status === 413) return new MediaError(code === 'quota_exceeded' ? 'quota' : code === 'daily_limit_exceeded' ? 'daily' : 'too_large');
    if (status === 507 || code === 'insufficient_storage') return new MediaError('storage');
    if (status === 429 && code === 'too_many_big') return new MediaError('busy');
    if (status === 410) return new MediaError('expired');
    if (status === 404 || status === 403) return new MediaError('not_found');
    if (status === 429) return new MediaError('rate', true);
    if (status === 401) return new MediaError('auth', true);
    if (status >= 500) return new MediaError('server', true);
    return new MediaError('server');
  }

  /** One full pass: hash everything, send what the server lacks. */
  private async pass(): Promise<UploadResult> {
    const { key, prefix, blob } = this.p;
    const received = await this.serverReceived();
    this.sent = received;
    this.set('uploading');
    const nChunks = Math.max(1, Math.ceil(blob.size / CHUNK_SIZE));
    const sha = new Sha256();
    let seg: Uint8Array[] = [];
    let segBytes = 0;
    let segStart = 0;
    let off = 0; // ciphertext offset of the next chunk
    for (let i = 0; i < nChunks; i++) {
      if (this.ctl.signal.aborted) throw new MediaError('canceled');
      const plain = new Uint8Array(await blob.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, blob.size)).arrayBuffer());
      const ct = await encryptChunk(key, prefix, i, i === nChunks - 1, plain);
      sha.update(ct);
      seg.push(ct);
      segBytes += ct.length;
      off += ct.length;
      if (seg.length === this.segChunks || i === nChunks - 1) {
        // skip only what the server fully has; a part file that ends mid-segment gets the tail from `received`
        if (off > received) await this.post(Math.max(segStart, received), seg, segBytes, Math.max(0, received - segStart));
        seg = [];
        segBytes = 0;
        segStart = off;
      }
    }
    return { ctSha256: toB64u(sha.digest()), ctSize: off };
  }

  private async post(offset: number, parts: Uint8Array[], bytes: number, skip = 0): Promise<void> {
    const whole = new Uint8Array(bytes);
    let p = 0;
    for (const x of parts) {
      whole.set(x, p);
      p += x.length;
    }
    const body = skip ? whole.subarray(skip) : whole;
    const r = await this.req(() => this.d.fetch(this.url(offset), { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' }, signal: this.ctl.signal }));
    if (r.ok) {
      this.conflicts = 0;
      this.sent = offset + body.length;
      this.set('uploading');
      return;
    }
    if (r.status === 409) {
      // wrong offset (carries `received`): redo the pass from the server's view; without `received` the id belongs to someone else
      const j = (await r.json().catch(() => ({}))) as { received?: number };
      if (typeof j.received !== 'number' || ++this.conflicts > 5) throw new MediaError('server'); // bounded: never loop forever
      throw new MediaError('server', true);
    }
    throw this.mapStatus(r.status, await errorCode(r));
  }
}

async function errorCode(r: Response): Promise<string> {
  try {
    return ((await r.json()) as { error?: string }).error ?? '';
  } catch {
    return '';
  }
}
