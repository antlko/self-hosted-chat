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

/**
 * Forward by reference: asks the server to also serve the blob to `chatId` (POST /api/media/{id}/ref). Resolves `true` when the ref exists,
 * `false` when the blob is gone for good (404 not found / not allowed, 410 expired): the caller falls back to download + re-upload.
 * Anything else (offline, 429, 5xx) throws, so the target is reported as failed and can be retried.
 */
export async function addMediaRef(mediaId: string, chatId: string): Promise<boolean> {
  const r = await f(`/api/media/${encodeURIComponent(mediaId)}/ref?chat=${encodeURIComponent(chatId)}`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
  if (r.status === 204) return true;
  if (r.status === 404 || r.status === 410) return false;
  throw new Error(`ref ${r.status}`);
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
