/**
 * Round video recording (ADR-015, docs/MEDIA.md): the camera is opened only by `start()`, which the controller calls after a >= 250 ms hold (never on a
 * tap, never pre-warmed). It reuses `VoiceRecorder` (same cleanup, interruption and container-fallback logic) with a video profile: one MediaRecorder on
 * the camera stream, no canvas re-encode, ~500 kbps video + 48 kbps audio, <= 120 s (about 8 MB). The circle is made by the players (`object-fit: cover`).
 */
import { VNOTE_MAX_SIZE } from '../engine/body';
import { type RecProfile, type RecorderDeps, type Recording, type StopReason, VoiceRecorder } from './voice';
import { VIDEO_CANDIDATES } from './vnoteMime';

export const MAX_VNOTE_SEC = 120;
export const MIN_VNOTE_SEC = 1;
export const VNOTE_VIDEO_BPS = 500_000;
export const VNOTE_AUDIO_BPS = 48_000;
export const VNOTE_SIDE = 480;
export const VNOTE_THUMB_PX = 64;
export { VNOTE_MAX_SIZE };

export const VNOTE_PROFILE: RecProfile = {
  constraints: {
    video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 }, aspectRatio: { ideal: 1 } },
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  },
  candidates: VIDEO_CANDIDATES,
  fallbackMime: 'video/webm',
  bitrates: { videoBitsPerSecond: VNOTE_VIDEO_BPS, audioBitsPerSecond: VNOTE_AUDIO_BPS },
  maxSec: MAX_VNOTE_SEC,
  analyser: false,
};

const MIME_OK = /^video\/(mp4|webm)(;codecs=[\w.,+\- "]+)?$/;
/** The message's `mime` must pass the receiver's decoder: a browser-reported odd string degrades to its base type, then to webm. */
export function vnoteMime(m: string): string {
  const s = m.trim().toLowerCase();
  if (MIME_OK.test(s)) return s;
  const base = s.split(';')[0]!;
  return MIME_OK.test(base) ? base : 'video/webm';
}

export interface VnoteRecording extends Recording {
  /** standard base64 JPEG, 64 px, a lit frame near the start (absent when none could be taken: the bubble shows a placeholder) */
  thumb?: string;
  /** edge of the square source, 96..720 */
  side: number;
}

/** Longest base64 thumb we send (the receive cap in engine/body.ts is 3000). */
export const VNOTE_THUMB_MAX_B64 = 2900;
const JPEG_PREFIX = 'data:image/jpeg;base64,';
const SETTLE_MS = 600;
const POLL_MS = 150;
const GIVE_UP_MS = 1500;
const DARK_LUMA = 24;
/** Below this mean luma a frame is plain black (a camera that had not started): never sent as a thumb, the bubble shows its accent placeholder instead. */
export const BLACK_LUMA = 6;
const BLOB_SEEK_S = [0.4, 0.8, 0.2, 1.2];
const BLOB_TIMEOUT_MS = 2500;

/** Mean luma (0..255) of RGBA pixels. */
export function avgLuma(rgba: ArrayLike<number>): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < rgba.length; i += 4) {
    sum += 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    n++;
  }
  return n ? sum / n : 0;
}

/** Base64 JPEG of the canvas: q0.7, then q0.5 when over the size budget; undefined when still too big. */
export function encodeThumb(c: { toDataURL(type: string, q: number): string }): string | undefined {
  for (const q of [0.7, 0.5]) {
    const url = c.toDataURL('image/jpeg', q);
    if (!url.startsWith(JPEG_PREFIX)) return undefined;
    const b64 = url.slice(JPEG_PREFIX.length);
    if (b64.length <= VNOTE_THUMB_MAX_B64) return b64;
  }
  return undefined;
}

/** A camera's first frames are often black: wait ~600 ms, then poll until the frame is not dark (mean luma > 24) or 1.5 s passed. */
export async function waitBrightFrame(lumaNow: () => number, sleep: (ms: number) => Promise<void>): Promise<void> {
  await sleep(SETTLE_MS);
  for (let waited = 0; waited < GIVE_UP_MS; waited += POLL_MS) {
    if (lumaNow() > DARK_LUMA) return;
    await sleep(POLL_MS);
  }
}

/** A frame of a live camera stream as a 64 px centre-cropped JPEG (base64 without the data: prefix), taken once the picture is lit. Never throws: undefined when nothing could be drawn. */
export async function grabFirstFrame(stream: MediaStream): Promise<string | undefined> {
  const v = document.createElement('video');
  try {
    v.muted = true;
    v.playsInline = true;
    v.srcObject = new MediaStream(stream.getVideoTracks()); // video only: nothing audible can leak out of this element
    await new Promise<void>((res, rej) => {
      const id = window.setTimeout(() => rej(new Error('no frame')), 2500);
      const ok = () => {
        window.clearTimeout(id);
        res();
      };
      if (v.readyState >= 2) return ok();
      v.addEventListener('loadeddata', ok, { once: true });
      void v.play().catch(rej);
    });
    if (!v.videoWidth || !v.videoHeight) return undefined;
    const s = Math.min(v.videoWidth, v.videoHeight);
    const sx = (v.videoWidth - s) / 2;
    const sy = (v.videoHeight - s) / 2;
    const probe = document.createElement('canvas');
    probe.width = probe.height = 8;
    const pg = probe.getContext('2d', { willReadFrequently: true });
    const lumaNow = () => {
      if (!pg) return 255;
      try {
        pg.drawImage(v, sx, sy, s, s, 0, 0, 8, 8);
        return avgLuma(pg.getImageData(0, 0, 8, 8).data);
      } catch {
        return 255;
      }
    };
    await waitBrightFrame(lumaNow, (ms) => new Promise((r) => window.setTimeout(r, ms)));
    const c = document.createElement('canvas');
    c.width = c.height = VNOTE_THUMB_PX;
    const g = c.getContext('2d');
    if (!g) return undefined;
    g.drawImage(v, sx, sy, s, s, 0, 0, VNOTE_THUMB_PX, VNOTE_THUMB_PX);
    if (canvasLuma(g) < BLACK_LUMA) return undefined;
    return encodeThumb(c);
  } catch {
    return undefined;
  } finally {
    v.pause();
    v.srcObject = null;
  }
}

function canvasLuma(g: CanvasRenderingContext2D): number {
  try {
    return avgLuma(g.getImageData(0, 0, VNOTE_THUMB_PX, VNOTE_THUMB_PX).data);
  } catch {
    return 255; // unreadable canvas: cannot judge, keep the frame
  }
}

/**
 * A poster taken from the RECORDED blob (more reliable than a frame of a live MediaStream, which is black on some browsers): seek a hidden video to a
 * few moments in turn, keep the first frame that is lit (mean luma > 24), else the brightest one unless it is black. Never throws.
 */
export async function thumbFromBlob(blob: Blob, timeoutMs = BLOB_TIMEOUT_MS): Promise<string | undefined> {
  let url = '';
  const v = document.createElement('video');
  try {
    if (!v.canPlayType('video/webm') && !v.canPlayType('video/mp4')) return undefined; // nothing here can decode a recording (also jsdom)
    url = URL.createObjectURL(blob);
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const end = Date.now() + timeoutMs;
    const once = (ev: string) =>
      new Promise<void>((res, rej) => {
        const id = window.setTimeout(() => rej(new Error('timeout')), Math.max(50, end - Date.now()));
        v.addEventListener(ev, () => (window.clearTimeout(id), res()), { once: true });
        v.addEventListener('error', () => (window.clearTimeout(id), rej(new Error('error'))), { once: true });
      });
    const meta = once('loadeddata');
    v.src = url;
    await meta;
    if (!v.videoWidth || !v.videoHeight) return undefined;
    const s = Math.min(v.videoWidth, v.videoHeight);
    const sx = (v.videoWidth - s) / 2;
    const sy = (v.videoHeight - s) / 2;
    const c = document.createElement('canvas');
    c.width = c.height = VNOTE_THUMB_PX;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return undefined;
    let best: { luma: number; b64: string } | undefined;
    const times = BLOB_SEEK_S.map((t) => (Number.isFinite(v.duration) && v.duration > 0 ? Math.min(t, v.duration * 0.9) : t));
    if (Number.isFinite(v.duration) && v.duration > 1) times.splice(1, 0, v.duration / 2);
    for (const t of times) {
      try {
        const seeked = once('seeked');
        seeked.catch(() => undefined); // an assignment that throws must not leave this promise rejecting unhandled
        v.currentTime = t;
        await seeked;
      } catch {
        break;
      }
      g.drawImage(v, sx, sy, s, s, 0, 0, VNOTE_THUMB_PX, VNOTE_THUMB_PX);
      const luma = canvasLuma(g);
      if (luma < BLACK_LUMA) continue;
      const b64 = encodeThumb(c);
      if (!b64) continue;
      if (!best || luma > best.luma) best = { luma, b64 };
      if (luma > DARK_LUMA) break;
    }
    return best?.b64;
  } catch {
    return undefined;
  } finally {
    v.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
  }
}

export class VnoteRecorder {
  private readonly inner: VoiceRecorder;
  private thumbP: Promise<string | undefined> = Promise.resolve(undefined);
  private side = VNOTE_SIDE;

  constructor(
    private readonly d: RecorderDeps,
    private readonly grab: (s: MediaStream) => Promise<string | undefined> = grabFirstFrame,
    private readonly fromBlob: (b: Blob) => Promise<string | undefined> = thumbFromBlob,
  ) {
    this.inner = new VoiceRecorder(d, VNOTE_PROFILE);
  }

  /** the live camera stream (for the preview) while recording */
  get liveStream(): MediaStream | undefined {
    return this.inner.liveStream;
  }
  get elapsed(): number {
    return this.inner.elapsed;
  }
  set onLevel(f: ((level: number, elapsedSec: number) => void) | undefined) {
    this.inner.onLevel = f;
  }
  set onEnded(f: ((why: StopReason) => void) | undefined) {
    this.inner.onEnded = f;
  }

  /** Opens camera + microphone and starts. Throws the getUserMedia error; nothing stays open then. */
  async start(): Promise<void> {
    await this.inner.start();
    const s = this.inner.liveStream;
    if (!s) return;
    const st = s.getVideoTracks()[0]?.getSettings?.();
    const edge = Math.min(st?.width || VNOTE_SIDE, st?.height || VNOTE_SIDE);
    this.side = Math.max(96, Math.min(720, Math.round(edge)));
    this.thumbP = this.grab(s).catch(() => undefined);
  }

  async finish(): Promise<VnoteRecording | null> {
    const r = await this.inner.finish();
    if (!r) return null;
    let timer = 0;
    const late = new Promise<undefined>((res) => {
      timer = this.d.setTimeout(() => res(undefined), 1000);
    });
    // the recorded blob is the primary source (a MediaStream-attached <video> can draw black); the live grab is the fallback
    const fromBlob = await this.fromBlob(r.blob).catch(() => undefined);
    const thumb = fromBlob ?? (await Promise.race([this.thumbP, late]));
    this.d.clearTimeout(timer);
    return { ...r, mime: vnoteMime(r.mime), duration: Math.round(r.duration * 10) / 10, side: this.side, ...(thumb ? { thumb } : {}) };
  }

  cancel(): void {
    this.inner.cancel();
  }
}
