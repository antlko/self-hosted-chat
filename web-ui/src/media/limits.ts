/**
 * Upload limits of this server (`GET /api/media/limits`), with safe defaults while they are unknown. Files up to `smallMax` are stored
 * the normal way; files between `smallMax` and `bigMax` are "big": kept on the server for `ttl` only, and counted against a daily
 * budget. Everything here is advice for the UI: the server enforces the real limits.
 */
import { signal } from '@preact/signals';
import { DEFAULT_SMALL_MAX } from './upload';

export interface MediaLimits {
  smallMax: number;
  bigMax: number;
  bigDaily: number;
  bigUsed: number;
  /** seconds a finished big file stays downloadable */
  ttl: number;
}

export const DEFAULT_LIMITS: MediaLimits = {
  smallMax: DEFAULT_SMALL_MAX,
  bigMax: 5 * 1024 ** 3,
  bigDaily: 20 * 1024 ** 3,
  bigUsed: 0,
  ttl: 24 * 3600,
};

export const mediaLimits = signal<MediaLimits>(DEFAULT_LIMITS);
/** Test hook. */
export function resetLimits(): void {
  mediaLimits.value = DEFAULT_LIMITS;
  lastOk = 0;
  inflight = null;
}
let inflight: Promise<MediaLimits> | null = null;
let lastOk = 0;
/** Limits younger than this are not asked for again (the daily "used" figure may lag by this much). */
const FRESH_MS = 30_000;

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);

/** Reads the limits (cached while a request is running); never throws: a failure keeps what is known. */
export function refreshLimits(f: (u: string) => Promise<Response> = (u) => fetch(u, { credentials: 'same-origin' }), now: () => number = Date.now): Promise<MediaLimits> {
  if (!inflight && lastOk && now() - lastOk < FRESH_MS) return Promise.resolve(mediaLimits.peek());
  inflight ??= (async () => {
    try {
      const r = await f('/api/media/limits');
      if (r.ok) {
        const j = (await r.json()) as Record<string, unknown>;
        lastOk = now();
        const prev = mediaLimits.peek();
        mediaLimits.value = {
          smallMax: num(j.smallMaxBytes, prev.smallMax),
          bigMax: num(j.bigMaxBytes, prev.bigMax),
          bigDaily: num(j.bigDailyBytes, prev.bigDaily),
          bigUsed: typeof j.bigUsedBytes === 'number' && j.bigUsedBytes >= 0 ? j.bigUsedBytes : prev.bigUsed,
          ttl: num(j.bigTtlSeconds, prev.ttl),
        };
      }
    } catch {
      /* offline or an older server: defaults stay */
    } finally {
      inflight = null;
    }
    return mediaLimits.peek();
  })();
  return inflight;
}

export type SizeClass = 'small' | 'big' | 'toobig';
export function classify(size: number, l: MediaLimits = mediaLimits.peek()): SizeClass {
  return size <= l.smallMax ? 'small' : size <= l.bigMax ? 'big' : 'toobig';
}

/** "5 GB" / "700 MB": binary sizes as people say them for limits. */
export function fmtLimit(n: number): string {
  const gib = n / 1024 ** 3;
  if (gib >= 1) return `${Math.round(gib * 10) / 10} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}
export const ttlHours = (l: MediaLimits = mediaLimits.peek()): number => Math.max(1, Math.round(l.ttl / 3600));

/** The sentence for a failed big upload (null: nothing specific to say). */
export function uploadErrorKey(code: string | undefined): string | null {
  switch (code) {
    case 'daily':
      return 'media.errDaily';
    case 'busy':
      return 'media.errBusy';
    case 'storage':
      return 'media.errStorage';
    case 'quota':
      return 'media.errQuota';
    case 'too_large':
      return 'media.errTooLarge';
    default:
      return null;
  }
}
