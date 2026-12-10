import { downloadBlob, downloadDecrypt } from '../../media/download';
import type { SaveSink } from '../../media/filesink';
import { fromB64u } from '../../media/b64';
import { MediaError } from '../../media/errors';
import type { MediaCommon } from '../../engine/body';

const f = (u: string, i?: RequestInit) => fetch(u, { credentials: 'same-origin', ...i });

/** Decrypts one attachment into a Blob (photos, voice). Verifies every chunk, the size and the digest. */
export function fetchMediaBlob(m: MediaCommon, o: { signal?: AbortSignal; onProgress?: (plain: number) => void } = {}): Promise<Blob> {
  return downloadBlob({ url: `/api/media/${m.mediaId}`, key: fromB64u(m.key), prefix: fromB64u(m.noncePrefix), size: m.size, ctSha256: m.ctSha256, fetch: f, mime: m.mime, ...o });
}

/** Decrypts one attachment straight into a sink (big files): every chunk is authenticated, size and digest are checked at the end. */
export function streamMedia(m: MediaCommon, sink: SaveSink, o: { signal?: AbortSignal; onProgress?: (plain: number) => void } = {}): Promise<void> {
  return downloadDecrypt({ url: `/api/media/${m.mediaId}`, key: fromB64u(m.key), prefix: fromB64u(m.noncePrefix), size: m.size, ctSha256: m.ctSha256, fetch: f, sink, ...o });
}

/** At most 3 decrypting downloads at once (weak phones). */
let active = 0;
const waiters: (() => void)[] = [];
export async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

export { MediaError };
