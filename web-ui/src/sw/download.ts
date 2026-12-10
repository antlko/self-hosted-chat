/**
 * Streamed downloads (docs/MEDIA.md, "Saving big files"). A page that cannot write to disk itself (everything but desktop Chromium)
 * hands decrypted bytes to this worker over a MessagePort; the worker answers a navigation to `/_dl/<id>` with a streaming response
 * and `Content-Disposition: attachment`, so the browser's download manager writes the file to disk while it is still arriving: no
 * file-sized buffer anywhere, however big the file is.
 *
 * Port protocol. page -> worker: {t:'chunk', buf} | {t:'end'} | {t:'abort'}. worker -> page: {t:'ready'} (registered), {t:'pull'}
 * (the browser wants the next piece: send exactly one chunk), {t:'cancel'} (the user cancelled in the browser's download list).
 * One `pull` per chunk is the backpressure: the page never gets ahead of the disk by more than the stream's small queue.
 */
export const DL_PREFIX = '/_dl/';
export const DL_OPEN = 'dl-open';

interface PortLike {
  onmessage: ((e: { data: unknown }) => void) | null;
  postMessage(m: unknown): void;
}

interface Entry {
  name: string;
  size: number;
  port: PortLike;
}
const entries = new Map<string, Entry>();
/** An id that no download asked for within this time is forgotten (a page that registered and then died). */
const STALE_MS = 60_000;

const validId = (id: string): boolean => /^[A-Za-z0-9_-]{8,64}$/.test(id);

/** `Content-Disposition` for an arbitrary (already sanitised by the page, but never trusted here) name. */
export function disposition(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what a header must never carry
  const clean = name.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, '_').slice(0, 200) || 'file';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/%/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** The page announces a download: register it and say `ready` once the worker knows it. */
export function openDownload(id: string, name: string, size: number, port: PortLike, setTimer: (fn: () => void, ms: number) => unknown = setTimeout): boolean {
  if (!validId(id) || !Number.isFinite(size) || size < 0 || entries.size > 16) return false;
  entries.set(id, { name, size, port });
  setTimer(() => {
    const e = entries.get(id);
    if (e && e.port === port) entries.delete(id); // still unclaimed (a claimed entry was removed already)
  }, STALE_MS);
  port.postMessage({ t: 'ready' });
  return true;
}

/** Response for `/_dl/<id>` (null: not ours). Each id can be fetched once. */
export function handleDownload(url: URL): Response | null {
  if (!url.pathname.startsWith(DL_PREFIX)) return null;
  const id = url.pathname.slice(DL_PREFIX.length);
  const e = entries.get(id);
  if (!e) return new Response('gone', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  entries.delete(id);
  const port = e.port;
  let waiting: ((v: 'chunk' | 'end') => void) | null = null;
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  let finished = false;
  const settle = (kind: 'chunk' | 'end') => {
    const w = waiting;
    waiting = null;
    w?.(kind);
  };
  port.onmessage = (ev) => {
    const m = ev.data as { t?: string; buf?: ArrayBuffer } | null;
    if (!m || finished) return;
    if (m.t === 'chunk' && !!m.buf && typeof m.buf.byteLength === 'number') {
      ctl.enqueue(new Uint8Array(m.buf!));
      settle('chunk');
    } else if (m.t === 'end') {
      finished = true;
      ctl.close();
      settle('end');
    } else if (m.t === 'abort') {
      finished = true;
      ctl.error(new Error('aborted'));
      settle('end');
    }
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(c) {
        ctl = c;
      },
      pull() {
        if (finished) return;
        return new Promise<void>((resolve) => {
          waiting = () => resolve();
          port.postMessage({ t: 'pull' });
        });
      },
      cancel() {
        finished = true;
        port.postMessage({ t: 'cancel' });
        settle('end');
      },
    },
    { highWaterMark: 4 * 1024 * 1024, size: (c) => c.byteLength },
  );
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(e.size),
      'Content-Disposition': disposition(e.name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
