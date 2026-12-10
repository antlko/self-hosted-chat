/**
 * Where decrypted bytes of a BIG file go while they arrive (docs/MEDIA.md, "Saving big files"). Nothing here keeps the whole file in
 * memory unless the browser leaves no other way and the file is small enough for that.
 *
 *  1. File System Access (`showSaveFilePicker`): desktop Chromium. The user picks the place, bytes are written as they come.
 *  2. Service-worker stream: every other browser with a controlling worker. The worker answers `/_dl/<id>` with a stream and the
 *     browser's own download manager saves it to disk (sw/download.ts).
 *  3. A Blob in memory, only up to `BLOB_MAX`; above that the browser is called unsupported.
 *
 * `openSaveSink` MUST be called straight from the click (the picker and the download navigation need the user's gesture), before any
 * await that is not part of it.
 */
import { MediaError } from './errors';
import { saveBlob } from './save';

export interface SaveSink {
  readonly kind: 'fs' | 'sw' | 'blob';
  write(chunk: Uint8Array): Promise<void>;
  /** Everything arrived and was verified. */
  close(): Promise<void>;
  /** Failed or cancelled: discard what was written when the platform allows it. */
  abort(): Promise<void>;
}

/** Largest file kept in memory as the last resort. Phones get less. */
export const BLOB_MAX = 400 * 1024 * 1024;
const BLOB_MAX_DESKTOP = 1024 * 1024 * 1024;

type FsWritable = { write(d: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
type FsHandle = { createWritable(): Promise<FsWritable> };
type Picker = (o: { suggestedName: string }) => Promise<FsHandle>;

export interface SinkDeps {
  picker?: Picker;
  sw?: { controller: { postMessage(m: unknown, t: Transferable[]): void } | null };
  navigate?: (url: string) => void;
  id?: () => string;
  save?: (b: Blob, name: string) => void;
  coarse?: boolean;
  /** how long to wait for the worker to ask for the first bytes */
  startMs?: number;
}

function browserDeps(): SinkDeps {
  return {
    picker: (globalThis as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker?.bind(globalThis),
    sw: typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
    navigate: (u) => {
      const f = document.createElement('iframe');
      f.hidden = true;
      f.src = u; // an attachment response never replaces the page; the frame is only the carrier of the request
      document.body.appendChild(f);
      setTimeout(() => f.remove(), 120_000);
    },
    id: () => crypto.randomUUID().replace(/-/g, ''),
    save: saveBlob,
    coarse: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
  };
}

export async function openSaveSink(name: string, size: number, d: SinkDeps = browserDeps()): Promise<SaveSink> {
  if (d.picker) {
    // desktop Chromium: the picker is the first thing, inside the gesture
    let h: FsHandle;
    try {
      h = await d.picker({ suggestedName: name });
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw new MediaError('canceled');
      h = null as never; // blocked or failed: try the next way
    }
    if (h) {
      try {
        return fsSink(await h.createWritable());
      } catch {
        /* fall through */
      }
    }
  }
  if (d.sw?.controller && d.navigate && d.id) {
    const s = await swSink(name, size, d).catch(() => null);
    if (s) return batched(s, 1024 * 1024);
  }
  const limit = d.coarse ? BLOB_MAX : BLOB_MAX_DESKTOP;
  if (size > limit) throw new MediaError('unsupported');
  return blobSink(name, d.save ?? saveBlob);
}

function fsSink(w: FsWritable): SaveSink {
  return {
    kind: 'fs',
    write: (c) => w.write(c),
    close: () => w.close(),
    abort: () => w.abort().catch(() => undefined),
  };
}

function blobSink(name: string, save: (b: Blob, n: string) => void): SaveSink {
  const parts: BlobPart[] = [];
  let blob: Blob | null = null;
  let pending = 0;
  const fold = () => {
    blob = new Blob(blob ? [blob, ...parts] : parts, { type: 'application/octet-stream' });
    parts.length = 0;
    pending = 0;
  };
  return {
    kind: 'blob',
    async write(c) {
      parts.push(c as Uint8Array<ArrayBuffer>);
      pending += c.length;
      if (pending >= 4 * 1024 * 1024) fold();
    },
    async close() {
      fold();
      save(blob!, name);
    },
    async abort() {
      parts.length = 0;
      blob = null;
    },
  };
}

/** Streams through the service worker. Rejects when the worker does not take the download or never asks for data. */
function swSink(name: string, size: number, d: SinkDeps): Promise<SaveSink> {
  const id = d.id!();
  const ch = new MessageChannel();
  const port = ch.port1;
  let pulls = 0;
  let waiter: (() => void) | null = null;
  let dead: MediaError | null = null;
  const wake = () => {
    const w = waiter;
    waiter = null;
    w?.();
  };
  return new Promise<SaveSink>((resolve, reject) => {
    let started = false;
    const giveUp = setTimeout(() => {
      if (!started) {
        port.close();
        reject(new Error('no pull'));
      }
    }, d.startMs ?? 8000);
    port.onmessage = (e: MessageEvent) => {
      const t = (e.data as { t?: string })?.t;
      if (t === 'ready') {
        d.navigate!(`/_dl/${id}`); // still inside the click's activation when `openSaveSink` was called from it
      } else if (t === 'pull') {
        pulls++;
        if (!started) {
          started = true;
          clearTimeout(giveUp);
          resolve(sink);
        }
        wake();
      } else if (t === 'refused') {
        clearTimeout(giveUp);
        reject(new Error('refused'));
      } else if (t === 'cancel') {
        dead = new MediaError('canceled');
        wake();
      }
    };
    const sink: SaveSink = {
      kind: 'sw',
      async write(c) {
        while (pulls === 0) {
          if (dead) throw dead;
          await new Promise<void>((r) => (waiter = r));
        }
        if (dead) throw dead;
        pulls--;
        // a copy: the transferred buffer is detached, and `c` may be a view into something the caller still uses
        const buf = c.byteOffset === 0 && c.byteLength === c.buffer.byteLength ? (c.buffer as ArrayBuffer) : (c.slice().buffer as ArrayBuffer);
        port.postMessage({ t: 'chunk', buf }, [buf]);
      },
      async close() {
        port.postMessage({ t: 'end' });
        setTimeout(() => port.close(), 1000);
      },
      async abort() {
        port.postMessage({ t: 'abort' });
        setTimeout(() => port.close(), 1000);
      },
    };
    d.sw!.controller!.postMessage({ type: 'dl-open', id, name, size }, [ch.port2]);
  });
}

/** Joins small writes (64 KiB frames) into ~1 MiB messages: far fewer postMessage calls for a multi-GB stream. */
export function batched(inner: SaveSink, at: number): SaveSink {
  let parts: Uint8Array[] = [];
  let n = 0;
  const flush = async () => {
    if (!n) return;
    const out = parts.length === 1 ? parts[0]! : new Uint8Array(n);
    if (parts.length > 1) {
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
    }
    parts = [];
    n = 0;
    await inner.write(out);
  };
  return {
    kind: inner.kind,
    async write(c) {
      parts.push(c);
      n += c.length;
      if (n >= at) await flush();
    },
    async close() {
      await flush();
      await inner.close();
    },
    abort: () => inner.abort(),
  };
}
