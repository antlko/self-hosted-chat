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
  /** standard base64 JPEG, 64 px, the first frame (absent when it could not be taken) */
  thumb?: string;
  /** edge of the square source, 96..720 */
  side: number;
}

/** First frame of a live camera stream as a 64 px centre-cropped JPEG (base64 without the data: prefix). Never throws: undefined when nothing could be drawn. */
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
    const c = document.createElement('canvas');
    c.width = c.height = VNOTE_THUMB_PX;
    const g = c.getContext('2d');
    if (!g) return undefined;
    const s = Math.min(v.videoWidth, v.videoHeight);
    g.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, VNOTE_THUMB_PX, VNOTE_THUMB_PX);
    const url = c.toDataURL('image/jpeg', 0.7);
    return url.startsWith('data:image/jpeg;base64,') ? url.slice('data:image/jpeg;base64,'.length) : undefined;
  } catch {
    return undefined;
  } finally {
    v.pause();
    v.srcObject = null;
  }
}

export class VnoteRecorder {
  private readonly inner: VoiceRecorder;
  private thumbP: Promise<string | undefined> = Promise.resolve(undefined);
  private side = VNOTE_SIDE;

  constructor(
    private readonly d: RecorderDeps,
    private readonly grab: (s: MediaStream) => Promise<string | undefined> = grabFirstFrame,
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
    const thumb = await Promise.race([this.thumbP, late]);
    this.d.clearTimeout(timer);
    return { ...r, mime: vnoteMime(r.mime), duration: Math.round(r.duration * 10) / 10, side: this.side, ...(thumb ? { thumb } : {}) };
  }

  cancel(): void {
    this.inner.cancel();
  }
}
