/**
 * Upload-then-send orchestration. A message exists in the chat only once every attachment is on the server (so the receiver never
 * sees a message that points at nothing); until then the composer tray shows progress/cancel/retry. The message is enqueued exactly
 * once, however often an upload had to be retried. Own photos/voice go straight into the decrypted cache (no re-download).
 */
import type { Extras, FileBody, PhotoBody, PhotoItem, VnoteBody, VoiceBody } from '../engine/body';
import { lockGeneration } from '../app/lockCleanup';
import { randomBytes } from '../crypto';
import { toB64u } from './b64';
import { MediaCache } from './cache';
import { sanitizeFileName } from './filename';
import { classify } from './limits';
import { sendViews, type SendView } from './sendstate';
import { UploadJob, type UploadParams } from './upload';

export interface PhotoAtt {
  blob: Blob;
  w: number;
  h: number;
  thumb: string;
  bg: string;
}
export interface Deps {
  makeJob(p: UploadParams): UploadJob;
  enqueue(chatId: string, body: PhotoBody | FileBody | VoiceBody | VnoteBody): Promise<unknown>;
  cache: Pick<MediaCache, 'put'>;
  uuid(): string;
  /** how many records upload at once */
  concurrency?: number;
}

interface Item {
  job: UploadJob;
  key: Uint8Array;
  prefix: Uint8Array;
  mediaId: string;
  blob: Blob;
  mime: string;
}

type Build = (done: { item: Item; ctSha256: string }[]) => PhotoBody | FileBody | VoiceBody | VnoteBody;

export class Sender {
  private running = 0;
  private waiters: (() => void)[] = [];
  readonly records = new Set<Record>();
  constructor(private readonly d: Deps) {}

  private async slot(): Promise<void> {
    const max = this.d.concurrency ?? 2;
    if (this.running >= max) await new Promise<void>((r) => this.waiters.push(r));
    this.running++;
  }
  private free(): void {
    this.running--;
    this.waiters.shift()?.();
  }

  private item(chatId: string, blob: Blob, mime: string): Item {
    const key = randomBytes(32);
    const prefix = randomBytes(8);
    const mediaId = this.d.uuid();
    return { key, prefix, mediaId, blob, mime, job: this.d.makeJob({ chatId, mediaId, key, prefix, blob }) };
  }

  private common(it: Item, ctSha256: string) {
    return { mediaId: it.mediaId, key: toB64u(it.key), noncePrefix: toB64u(it.prefix), ctSha256, mime: it.mime, size: it.blob.size };
  }

  /** Photos (compressed JPEGs) as one album message. */
  photos(chatId: string, photos: PhotoAtt[], caption?: string, extras: Extras = {}): Record {
    const items = photos.map((p) => this.item(chatId, p.blob, 'image/jpeg'));
    return this.add(chatId, 'photo', items, {
      thumb: photos[0]!.thumb,
      bg: photos[0]!.bg,
      count: photos.length,
      build: (done) => {
        const pi = done.map(({ item, ctSha256 }, i): PhotoItem => ({ ...this.common(item, ctSha256), w: photos[i]!.w, h: photos[i]!.h, thumb: photos[i]!.thumb, bg: photos[i]!.bg }));
        const [first, ...more] = pi;
        const body: PhotoBody = { v: 1, t: 'photo', ...first!, ...(caption?.trim() ? { caption: caption.trim() } : {}), ...(more.length ? { more } : {}), ...extras };
        return body;
      },
    });
  }

  /** One file, original bytes. */
  file(chatId: string, file: Blob & { name?: string }, name?: string, extras: Extras = {}): Record {
    const it = this.item(chatId, file, file.type || 'application/octet-stream');
    const fname = sanitizeFileName(name ?? file.name ?? 'file');
    return this.add(chatId, 'file', [it], { count: 1, name: fname, build: ([d]) => ({ v: 1, t: 'file', ...this.common(d!.item, d!.ctSha256), name: fname, ...extras }) });
  }

  voice(chatId: string, rec: { blob: Blob; mime: string; duration: number; waveform: number[] }, extras: Extras = {}): Record {
    const it = this.item(chatId, rec.blob, rec.mime);
    return this.add(chatId, 'voice', [it], { count: 1, build: ([d]) => ({ v: 1, t: 'voice', ...this.common(d!.item, d!.ctSha256), duration: Math.round(rec.duration * 10) / 10, waveform: rec.waveform, ...extras }) });
  }

  /** One round video (ADR-015): the recorded blob as is, with its 64 px first-frame thumb. */
  vnote(chatId: string, rec: { blob: Blob; mime: string; duration: number; side: number; thumb?: string }, extras: Extras = {}): Record {
    const it = this.item(chatId, rec.blob, rec.mime);
    return this.add(chatId, 'vnote', [it], {
      count: 1,
      thumb: rec.thumb,
      build: ([d]) => ({ v: 1, t: 'vnote', ...this.common(d!.item, d!.ctSha256), ...(rec.thumb ? { thumb: rec.thumb } : {}), duration: Math.round(rec.duration * 10) / 10, side: rec.side, ...extras }),
    });
  }

  /**
   * Forward by reference: the attachments are already on the server (the caller registered a ref for this chat), so nothing is uploaded; the
   * message with the same keys is queued directly. Resolves once it is in the outbox, rejects when the engine refuses it.
   */
  reference(chatId: string, body: PhotoBody | FileBody | VoiceBody | VnoteBody): Promise<unknown> {
    return this.d.enqueue(chatId, body);
  }

  private add(chatId: string, kind: SendView['kind'], items: Item[], o: { thumb?: string; bg?: string; count: number; name?: string; build: Build }): Record {
    const r = new Record(chatId, kind, items, o, this.d, (rec) => this.run(rec), () => this.forget(r));
    this.records.add(r);
    void this.run(r);
    return r;
  }

  private forget(r: Record): void {
    this.records.delete(r);
    sendViews.value = sendViews.peek().filter((v) => v.id !== r.id);
  }

  private async run(r: Record): Promise<void> {
    await this.slot();
    try {
      await r.execute();
    } finally {
      this.free();
    }
  }
}

export class Record {
  readonly id: string;
  state: SendView['state'] = 'uploading';
  private enqueued = false;
  private cancelled = false;

  constructor(
    readonly chatId: string,
    readonly kind: SendView['kind'],
    readonly items: Item[],
    private readonly o: { thumb?: string; bg?: string; count: number; name?: string; build: Build },
    private readonly d: Deps,
    private readonly rerun: (r: Record) => Promise<void>,
    private readonly forget: () => void,
  ) {
    this.id = d.uuid();
    for (const it of items) it.job.subscribe(() => this.publish());
    this.publish();
  }

  get progress(): number {
    const total = this.items.reduce((s, i) => s + i.job.total, 0);
    const sent = this.items.reduce((s, i) => s + (i.job.state === 'done' ? i.job.total : i.job.sent), 0);
    return total ? Math.min(1, sent / total) : 0;
  }

  private view(): SendView {
    return {
      id: this.id,
      chatId: this.chatId,
      kind: this.kind,
      thumb: this.o.thumb,
      bg: this.o.bg,
      count: this.o.count,
      name: this.o.name,
      progress: this.progress,
      state: this.state,
      error: this.state === 'failed' || this.state === 'waiting' ? this.items.find((i) => i.job.error)?.job.error : undefined,
      big: this.items.some((i) => classify(i.blob.size) !== 'small'),
      cancel: () => this.cancel(),
      retry: () => this.retry(),
    };
  }

  private publish(): void {
    if (this.cancelled) return;
    if (this.state !== 'sending' && this.state !== 'failed') {
      const waiting = this.items.some((i) => i.job.state === 'waiting');
      this.state = waiting ? 'waiting' : 'uploading';
    }
    const v = this.view();
    const cur = sendViews.peek();
    sendViews.value = cur.some((x) => x.id === this.id) ? cur.map((x) => (x.id === this.id ? v : x)) : [...cur, v];
  }

  /** Uploads all attachments (jobs retry by themselves while offline), then enqueues the message once. */
  async execute(): Promise<void> {
    if (this.cancelled) return;
    this.state = 'uploading';
    this.publish();
    for (const it of this.items) {
      if (it.job.state === 'done') continue;
      const s = await it.job.start();
      if (this.cancelled || s === 'canceled') return;
      if (s === 'failed') {
        this.state = 'failed';
        this.publish();
        return;
      }
    }
    await this.finish();
  }

  private async finish(): Promise<void> {
    if (this.cancelled || this.enqueued) return;
    this.state = 'sending';
    this.publish();
    const gen = lockGeneration();
    const done = this.items.map((item) => ({ item, ctSha256: item.job.result!.ctSha256 }));
    try {
      await this.d.enqueue(this.chatId, this.o.build(done));
    } catch {
      this.state = 'failed'; // e.g. key change pending, passive tab: the upload is kept, Retry only re-queues the message
      this.publish();
      return;
    }
    this.enqueued = true;
    // not after a lock that arrived meanwhile: that would make a fresh blob URL of decrypted media right after the cache was emptied
    if (this.kind !== 'file' && !this.cancelled && gen === lockGeneration()) for (const it of this.items) this.d.cache.put(it.mediaId, it.blob);
    this.forget();
  }

  cancel(): void {
    if (this.enqueued) return;
    this.cancelled = true;
    for (const it of this.items) it.job.cancel();
    this.forget();
  }

  retry(): void {
    if (this.cancelled || this.enqueued) return;
    if (this.state !== 'failed' && this.state !== 'waiting') return;
    for (const it of this.items) if (it.job.state === 'waiting') void it.job.retry();
    if (this.state === 'failed') void this.rerun(this);
  }
}
