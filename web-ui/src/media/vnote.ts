/**
 * Round video recording (ADR-015, docs/MEDIA.md): the camera is opened only by `start()`, which the controller calls after a >= 250 ms hold (never on a
 * tap, never pre-warmed). It reuses `VoiceRecorder` (same cleanup, interruption and container-fallback logic) with a video profile: one MediaRecorder on
 * the camera stream, ~500 kbps video + 48 kbps audio, <= 120 s (about 8 MB). The circle is made by the players (`object-fit: cover`).
 *
 * Camera flip and software zoom need a stream whose video source can change under ONE MediaRecorder (replacing a track of a recorded stream stops the
 * recorder in Chromium and Safari). So when the device has two cameras, or its camera has no hardware zoom, the camera is drawn into a 480x480 canvas
 * (`Compositor`, ~30 fps, centre square crop, never mirrored) and the canvas stream + the original audio track are recorded. A single camera with
 * hardware zoom is recorded directly, exactly as before.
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

export type Facing = 'user' | 'environment';
export const otherFacing = (f: Facing): Facing => (f === 'user' ? 'environment' : 'user');
/** Software zoom ceiling (a canvas crop; beyond ~3x a 480 px circle is just blur). */
export const MAX_SOFT_ZOOM = 3;
const HW_ZOOM_CAP = 10;
const FRAME_MS = 33;

/** Clamp a zoom factor to [min, max]; NaN falls back to min. */
export function clampZoom(z: number, min = 1, max = MAX_SOFT_ZOOM): number {
  if (!Number.isFinite(z)) return min;
  return Math.min(max, Math.max(min, z));
}
/** Zoom after a pinch: the start zoom scaled by how much the finger distance changed (distances in px, both > 0). */
export function pinchZoom(startZoom: number, startDist: number, dist: number, min = 1, max = MAX_SOFT_ZOOM): number {
  if (!(startDist > 0) || !(dist > 0)) return clampZoom(startZoom, min, max);
  return clampZoom((startZoom * dist) / startDist, min, max);
}
/** The centre square of a w x h frame that a `zoom`x crop shows (source pixels). */
export function cropRect(w: number, h: number, zoom: number): { sx: number; sy: number; s: number } {
  const side = Math.min(w, h) / Math.max(1, zoom);
  return { sx: (w - side) / 2, sy: (h - side) / 2, s: side };
}

const videoConstraint = (facing: Facing | { exact: Facing }): MediaTrackConstraints => ({ facingMode: facing, width: { ideal: 480 }, height: { ideal: 480 }, aspectRatio: { ideal: 1 } });

export const VNOTE_PROFILE: RecProfile = {
  constraints: {
    video: videoConstraint('user'),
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

/** The camera as a canvas stream: one continuous video track whose source (camera, zoom) can change while the MediaRecorder keeps running. */
export interface Comp {
  readonly stream: MediaStream;
  setSource(cam: MediaStream): void;
  setZoom(z: number): void;
  dispose(): void;
}
export type MakeComp = (cam: MediaStream, d: RecorderDeps) => Comp | undefined;

/** The browser compositor; undefined where a canvas cannot be captured (the recording then goes direct, without flip and software zoom). */
export const makeCanvasComp: MakeComp = (cam, d) => {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  const cs = canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };
  const g = canvas.getContext('2d');
  if (typeof cs.captureStream !== 'function' || !g) return undefined;
  canvas.width = canvas.height = VNOTE_SIDE;
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  // Safari may not decode a video that is not in the document: keep it there, invisible and inert
  v.setAttribute('aria-hidden', 'true');
  v.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;inline-size:2px;block-size:2px;opacity:0;pointer-events:none';
  document.body.appendChild(v);
  let zoom = 1;
  const attach = (c: MediaStream) => {
    v.srcObject = new MediaStream(c.getVideoTracks());
    void v.play().catch(() => undefined);
  };
  attach(cam);
  const draw = () => {
    if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) return; // between two cameras: the last frame stays
    const r = cropRect(v.videoWidth, v.videoHeight, zoom);
    g.drawImage(v, r.sx, r.sy, r.s, r.s, 0, 0, VNOTE_SIDE, VNOTE_SIDE);
  };
  draw();
  const timer = d.setInterval(draw, FRAME_MS);
  const out = cs.captureStream(30);
  for (const a of cam.getAudioTracks()) out.addTrack(a);
  return {
    stream: out,
    setSource: attach,
    setZoom: (z) => {
      zoom = z;
    },
    dispose: () => {
      d.clearInterval(timer);
      v.pause();
      v.srcObject = null;
      v.remove();
    },
  };
};

const hasFacing = (f: unknown): f is Facing => f === 'user' || f === 'environment';
type ZoomCaps = { zoom?: { min?: number; max?: number } };

export class VnoteRecorder {
  private readonly inner: VoiceRecorder;
  private thumbP: Promise<string | undefined> = Promise.resolve(undefined);
  private side = VNOTE_SIDE;
  private comp?: Comp;
  private cam?: MediaStream; // the real camera (+ mic) stream
  private camTrack?: MediaStreamTrack;
  private flipping = false;
  private hwZoom = false;
  private _facing: Facing = 'user';
  private _canFlip = false;
  private _zoom = 1;
  private _zoomMin = 1;
  private _zoomMax = 1;
  private gone = false;
  /** facing / zoom / flip availability changed (the UI re-reads the getters) */
  onChange?: () => void;

  constructor(
    private readonly d: RecorderDeps,
    private readonly grab: (s: MediaStream) => Promise<string | undefined> = grabFirstFrame,
    private readonly fromBlob: (b: Blob) => Promise<string | undefined> = thumbFromBlob,
    private readonly makeComp: MakeComp = makeCanvasComp,
    private readonly countCams: () => Promise<number> = defaultCountCams,
  ) {
    this.inner = new VoiceRecorder({ ...d, getUserMedia: (c) => this.open(c) }, VNOTE_PROFILE);
  }

  get facing(): Facing {
    return this._facing;
  }
  /** a flip button makes sense: two cameras that report a facing, and a stream that can change its source */
  get canFlip(): boolean {
    return this._canFlip && !this.gone;
  }
  get busy(): boolean {
    return this.flipping;
  }
  get zoom(): number {
    return this._zoom;
  }
  get zoomMin(): number {
    return this._zoomMin;
  }
  get zoomMax(): number {
    return this._zoomMax;
  }
  get canZoom(): boolean {
    return this._zoomMax > this._zoomMin;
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

  /** getUserMedia for the inner recorder: the camera, and (when flip or software zoom is needed) the canvas stream that is recorded instead. */
  private async open(c: MediaStreamConstraints): Promise<MediaStream> {
    const cam = await this.d.getUserMedia(c);
    this.cam = cam;
    const track = cam.getVideoTracks()[0];
    this.camTrack = track;
    const f = track?.getSettings?.().facingMode;
    if (hasFacing(f)) this._facing = f;
    this.readZoomCaps();
    const supportsFacing = !!(typeof navigator !== 'undefined' && navigator.mediaDevices?.getSupportedConstraints?.().facingMode);
    const twoCams = hasFacing(f) && supportsFacing && (await this.countCams().catch(() => 0)) >= 2;
    if (twoCams || !this.hwZoom) {
      try {
        this.comp = this.makeComp(cam, this.d);
      } catch {
        this.comp = undefined;
      }
    }
    if (this.comp) {
      this._canFlip = twoCams;
      if (!this.hwZoom) this._zoomMax = MAX_SOFT_ZOOM;
      if (track) track.onended = () => this.camLost();
      return this.comp.stream;
    }
    return cam; // direct: no flip, no software zoom
  }

  private readZoomCaps(): void {
    this.hwZoom = false;
    this._zoom = 1;
    this._zoomMin = 1;
    this._zoomMax = 1;
    try {
      const z = (this.camTrack?.getCapabilities?.() as ZoomCaps | undefined)?.zoom;
      if (z && typeof z.max === 'number' && z.max > (z.min ?? 1)) {
        this.hwZoom = true;
        this._zoomMin = z.min ?? 1;
        this._zoomMax = Math.min(HW_ZOOM_CAP, z.max);
        this._zoom = this._zoomMin;
      }
    } catch {
      /* no capabilities: software zoom */
    }
  }

  /** The camera died by itself (unplugged, taken by another app): the canvas would freeze, so end the take the way an ended track does. */
  private camLost(): void {
    if (this.flipping || this.gone) return;
    for (const t of this.comp?.stream.getVideoTracks() ?? []) t.dispatchEvent(new Event('ended'));
  }

  /** Zoom to `z` (clamped); returns the zoom now in effect. Hardware zoom when the track has it, else the canvas crop (so the file has it too). */
  setZoom(z: number): number {
    const v = clampZoom(z, this._zoomMin, this._zoomMax);
    if (v === this._zoom || this.gone) return this._zoom;
    this._zoom = v;
    if (this.hwZoom) {
      void this.camTrack?.applyConstraints({ advanced: [{ zoom: v } as MediaTrackConstraintSet] }).catch(() => undefined);
    } else this.comp?.setZoom(v);
    this.onChange?.();
    return v;
  }

  /** Switch front <-> back camera inside the same recording. Resolves true when the other camera is live now. */
  async flip(): Promise<boolean> {
    const comp = this.comp;
    if (!comp || !this._canFlip || this.flipping || this.gone) return false;
    this.flipping = true;
    this.onChange?.();
    const next = otherFacing(this._facing);
    const old = this.camTrack;
    let ok = false;
    try {
      // iOS cannot open a second camera while the first is open: release it first, the canvas keeps its last frame meanwhile
      if (old) {
        old.onended = null;
        old.stop();
      }
      let s: MediaStream | undefined;
      try {
        s = await this.d.getUserMedia({ video: videoConstraint({ exact: next }) });
        ok = true;
      } catch {
        this._canFlip = false; // this device has no such camera (a desktop with two webcams): stop offering it
        s = await this.d.getUserMedia({ video: videoConstraint({ exact: this._facing }) }).catch(() => undefined);
      }
      if (this.gone) {
        for (const t of s?.getTracks() ?? []) t.stop();
        return false;
      }
      if (!s) {
        this.camLostNow();
        return false;
      }
      const track = s.getVideoTracks()[0];
      this.camTrack = track;
      if (track) track.onended = () => this.camLost();
      comp.setSource(s);
      if (ok) this._facing = next;
      this.readZoomCaps();
      if (!this.hwZoom) this._zoomMax = MAX_SOFT_ZOOM;
      comp.setZoom(1);
      if (this.hwZoom && track) void track.applyConstraints({ advanced: [{ zoom: this._zoomMin } as MediaTrackConstraintSet] }).catch(() => undefined);
      return ok;
    } finally {
      this.flipping = false;
      this.onChange?.();
    }
  }
  private camLostNow(): void {
    this.flipping = false;
    this.camLost();
  }

  /** Opens camera + microphone and starts. Throws the getUserMedia error; nothing stays open then. */
  async start(): Promise<void> {
    try {
      await this.inner.start();
    } catch (e) {
      this.dispose();
      throw e;
    }
    const s = this.inner.liveStream;
    if (!s) return;
    const st = s.getVideoTracks()[0]?.getSettings?.();
    const edge = Math.min(st?.width || VNOTE_SIDE, st?.height || VNOTE_SIDE);
    this.side = Math.max(96, Math.min(720, Math.round(edge)));
    this.thumbP = this.grab(s).catch(() => undefined);
    this.onChange?.();
  }

  /** Stops the real camera and the canvas loop (the composed stream's own tracks are released by the inner recorder). */
  private dispose(): void {
    this.gone = true;
    this.comp?.dispose();
    this.comp = undefined;
    for (const t of this.cam?.getTracks() ?? []) {
      t.onended = null;
      try {
        t.stop();
      } catch {
        /* ignore */
      }
    }
    if (this.camTrack) {
      this.camTrack.onended = null;
      try {
        this.camTrack.stop();
      } catch {
        /* ignore */
      }
    }
    this.onChange?.();
  }

  async finish(): Promise<VnoteRecording | null> {
    const r = await this.inner.finish();
    this.dispose();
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
    this.dispose();
  }
}

async function defaultCountCams(): Promise<number> {
  const list = await navigator.mediaDevices.enumerateDevices();
  return list.filter((x) => x.kind === 'videoinput').length;
}
