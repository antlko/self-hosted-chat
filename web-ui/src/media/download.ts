/**
 * Streaming download + decrypt. The ciphertext is consumed chunk by chunk (one 64 KiB frame decrypted at a time); nothing is
 * exposed until every chunk authenticated, the declared size matched and the whole-file digest matched (`finish()` of the sink is
 * only called then). Truncation, reordering, tampering and a wrong key all reject the whole file.
 */
import { CHUNK_CT_SIZE, decryptChunk } from '../crypto';
import { toB64u } from './b64';
import { MediaError } from './errors';
import { Sha256 } from './sha256';
import type { FetchFn } from './upload';

export interface Sink {
  write(plain: Uint8Array): void | Promise<void>;
}

/** Blob sink that coalesces parts into a Blob every few MiB so that big files do not sit in the JS heap as thousands of arrays. */
export class BlobSink implements Sink {
  private parts: BlobPart[] = [];
  private pending = 0;
  private blob: Blob | null = null;
  constructor(
    private readonly mime: string,
    private readonly flushAt = 4 * 1024 * 1024,
  ) {}
  write(plain: Uint8Array): void {
    // decryptChunk returns a fresh array we own: no copy needed
    this.parts.push(plain as Uint8Array<ArrayBuffer>);
    this.pending += plain.length;
    if (this.pending >= this.flushAt) this.coalesce();
  }
  private coalesce(): void {
    this.blob = new Blob(this.blob ? [this.blob, ...this.parts] : this.parts, { type: this.mime });
    this.parts = [];
    this.pending = 0;
  }
  finish(): Blob {
    this.coalesce();
    return this.blob!;
  }
}

export interface DownloadParams {
  url: string;
  key: Uint8Array;
  prefix: Uint8Array;
  /** plaintext size from the message */
  size: number;
  ctSha256: string;
  fetch: FetchFn;
  sink: Sink;
  signal?: AbortSignal;
  /** plaintext bytes written so far */
  onProgress?: (plainBytes: number) => void;
}

function statusError(status: number): MediaError {
  if (status === 410) return new MediaError('expired'); // a big file past its storage time
  if (status === 404 || status === 403) return new MediaError('not_found', status === 404); // 404 may be "not uploaded yet": callers may retry
  if (status === 401) return new MediaError('auth', true);
  if (status === 429 || status >= 500) return new MediaError('server', true);
  return new MediaError('server');
}

export async function downloadDecrypt(p: DownloadParams): Promise<void> {
  let res: Response;
  try {
    res = await p.fetch(p.url, { signal: p.signal });
  } catch {
    if (p.signal?.aborted) throw new MediaError('canceled');
    throw new MediaError('network', true);
  }
  if (!res.ok) throw statusError(res.status);
  const sha = new Sha256();
  let queue: Uint8Array[] = [];
  let queued = 0;
  let index = 0;
  let plainTotal = 0;
  let ctTotal = 0;

  const take = (n: number): Uint8Array => {
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const head = queue[0]!;
      const need = n - o;
      if (head.length <= need) {
        out.set(head, o);
        o += head.length;
        queue.shift();
      } else {
        out.set(head.subarray(0, need), o);
        queue[0] = head.subarray(need);
        o += need;
      }
    }
    queued -= n;
    return out;
  };

  const emit = async (ct: Uint8Array, final: boolean) => {
    let plain: Uint8Array;
    try {
      plain = await decryptChunk(p.key, p.prefix, index++, final, ct);
    } catch {
      throw new MediaError('corrupt');
    }
    plainTotal += plain.length;
    if (plainTotal > p.size) throw new MediaError('size');
    await p.sink.write(plain);
    p.onProgress?.(plainTotal);
  };

  try {
    const feed = async (data: Uint8Array) => {
      sha.update(data);
      ctTotal += data.length;
      if (ctTotal > p.size + (Math.ceil(p.size / (CHUNK_CT_SIZE - 16)) + 1) * 16) throw new MediaError('size'); // more bytes than the message promised
      queue.push(data);
      queued += data.length;
      // a chunk is only known to be non-final once at least one more byte exists
      while (queued > CHUNK_CT_SIZE) await emit(take(CHUNK_CT_SIZE), false);
    };
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) await feed(value);
      }
    } else {
      await feed(new Uint8Array(await res.arrayBuffer())); // engines without streaming bodies: still chunked decrypt
    }
  } catch (e) {
    if (e instanceof MediaError) throw e;
    if (p.signal?.aborted) throw new MediaError('canceled');
    throw new MediaError('network', true);
  }
  if (queued === 0) throw new MediaError('corrupt'); // empty / truncated to nothing
  await emit(take(queued), true);
  if (plainTotal !== p.size) throw new MediaError('size');
  queue = [];
  if (toB64u(sha.digest()) !== p.ctSha256) throw new MediaError('corrupt');
}

/** Convenience: download into a Blob (photos, voice). */
export async function downloadBlob(p: Omit<DownloadParams, 'sink'> & { mime: string }): Promise<Blob> {
  const sink = new BlobSink(p.mime);
  await downloadDecrypt({ ...p, sink });
  return sink.finish();
}
