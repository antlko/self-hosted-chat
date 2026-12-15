import { describe, expect, it, vi } from 'vitest';
import { decodeBody, encodeBody } from '../engine/body';
import { MAX_SOFT_ZOOM, avgLuma, clampZoom, cropRect, encodeThumb, otherFacing, pinchZoom, type Comp, waitBrightFrame, MAX_VNOTE_SEC, VNOTE_AUDIO_BPS, VNOTE_VIDEO_BPS, VnoteRecorder, vnoteMime } from './vnote';
import { VIDEO_CANDIDATES, pickVideoMime } from './vnoteMime';
import type { RecorderDeps } from './voice';

describe('video container choice', () => {
  const only = (...ok: string[]) => (t: string) => ok.includes(t);
  it('order: mp4 with codecs, mp4, webm vp8/opus, webm, else none (no camera mode)', () => {
    expect(VIDEO_CANDIDATES).toEqual(['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm']);
    expect(pickVideoMime(only(...VIDEO_CANDIDATES))).toBe(VIDEO_CANDIDATES[0]);
    expect(pickVideoMime(only('video/mp4', 'video/webm'))).toBe('video/mp4');
    expect(pickVideoMime(only('video/webm;codecs=vp8,opus', 'video/webm'))).toBe('video/webm;codecs=vp8,opus');
    expect(pickVideoMime(only('video/webm'))).toBe('video/webm');
    expect(pickVideoMime(only('audio/mp4'))).toBe('');
    expect(pickVideoMime(undefined)).toBe('');
    expect(pickVideoMime(() => { throw new Error('x'); })).toBe('');
    expect(pickVideoMime(only(...VIDEO_CANDIDATES), [VIDEO_CANDIDATES[0]!])).toBe('video/mp4');
  });
  it('the message mime always passes the receiver decoder', () => {
    expect(vnoteMime('video/mp4;codecs="avc1.42E01E, mp4a.40.2"')).toBe('video/mp4;codecs="avc1.42e01e, mp4a.40.2"');
    expect(vnoteMime('video/webm;codecs=vp8,opus')).toBe('video/webm;codecs=vp8,opus');
    expect(vnoteMime('video/x-matroska;codecs=avc1')).toBe('video/webm');
    expect(vnoteMime('video/webm;codecs=<script>')).toBe('video/webm');
    expect(vnoteMime('')).toBe('video/webm');
  });
});

class FakeTrack {
  stopped = false;
  onended: (() => void) | null = null;
  constructor(public kind: string) {}
  stop() { this.stopped = true; }
  getSettings() { return { width: 640, height: 480 }; }
}
class FakeStream {
  tracks = [new FakeTrack('video'), new FakeTrack('audio')];
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
}
class FakeRecorder {
  static supported = ['video/webm;codecs=vp8,opus'];
  static last: FakeRecorder;
  static isTypeSupported = (t: string) => FakeRecorder.supported.includes(t);
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public stream: FakeStream, public opts: { mimeType?: string; audioBitsPerSecond?: number; videoBitsPerSecond?: number }) { this.mimeType = opts.mimeType ?? ''; FakeRecorder.last = this; }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive'; // per spec the state flips now; the last data and `stop` arrive LATER
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(3000)]) });
      this.onstop?.();
    }, 0);
  }
}
function mk(over: Partial<RecorderDeps> = {}) {
  let t = 0;
  const stream = new FakeStream();
  const timers: { cb: () => void; ms: number; id: number }[] = [];
  const gum = vi.fn<RecorderDeps['getUserMedia']>(async () => stream as unknown as MediaStream);
  const deps = {
    getUserMedia: gum,
    MediaRecorder: FakeRecorder as unknown as RecorderDeps['MediaRecorder'],
    now: () => t,
    setInterval: () => 1,
    clearInterval: () => undefined,
    setTimeout: (cb: () => void, ms: number) => { timers.push({ cb, ms, id: timers.length + 1 }); return timers.length; },
    clearTimeout: (id: number) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    ...over,
  } satisfies RecorderDeps;
  return { deps, gum, stream, advance: (ms: number) => { t += ms; }, timers };
}

describe('VnoteRecorder', () => {
  it('opens square front-camera video + processed mono audio at ~600+48 kbps, in the first recordable container', async () => {
    const m = mk();
    const r = new VnoteRecorder(m.deps, async () => 'THUMB', async () => undefined);
    await r.start();
    expect(m.gum).toHaveBeenCalledTimes(1);
    const c = m.gum.mock.calls[0]![0];
    expect(c.video).toMatchObject({ facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 }, aspectRatio: { ideal: 1 } });
    expect(c.audio).toMatchObject({ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    expect(FakeRecorder.last.opts).toEqual({ mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: VNOTE_VIDEO_BPS, audioBitsPerSecond: VNOTE_AUDIO_BPS });
    expect(r.liveStream).toBe(m.stream);
    m.advance(2500);
    const out = (await r.finish())!;
    expect(out.mime).toBe('video/webm;codecs=vp8,opus');
    expect(out.duration).toBe(2.5);
    expect(out.thumb).toBe('THUMB');
    expect(out.side).toBe(480); // min(640, 480)
    expect(m.stream.tracks.every((t) => t.stopped)).toBe(true); // camera AND microphone released
    // what the sender builds from it is accepted by the receiver's decoder
    const body = { v: 1, t: 'vnote', mediaId: '00000000-0000-4000-8000-000000000001', key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), mime: out.mime, size: out.blob.size, thumb: out.thumb, duration: out.duration, side: out.side };
    expect(decodeBody(encodeBody(body as never))).toMatchObject({ t: 'vnote', side: 480 });
  });
  it('a slow or failed thumbnail never blocks or fails the send', async () => {
    const m = mk();
    const r = new VnoteRecorder(m.deps, () => new Promise(() => undefined));
    await r.start();
    m.advance(1500);
    const p = r.finish();
    await new Promise((res) => setTimeout(res, 10)); // the recorder's final data event, then finish() starts its 1 s thumb wait
    m.timers.at(-1)!.cb(); // the thumb wait runs out
    const out = (await p)!;
    expect(out.thumb).toBeUndefined();
    const m2 = mk();
    const r2 = new VnoteRecorder(m2.deps, async () => { throw new Error('canvas'); });
    await r2.start();
    expect((await r2.finish())!.thumb).toBeUndefined();
  });
  it('the poster comes from the recorded blob first; the live grab is only the fallback', async () => {
    const m = mk();
    const fromBlob = vi.fn(async () => 'BLOBTHUMB');
    const r = new VnoteRecorder(m.deps, async () => 'LIVE', fromBlob);
    await r.start();
    await new Promise((res) => setTimeout(res, 10));
    const out = (await r.finish())!;
    expect(out.thumb).toBe('BLOBTHUMB');
    expect(fromBlob).toHaveBeenCalledTimes(1);
    const m2 = mk();
    const r2 = new VnoteRecorder(m2.deps, async () => 'LIVE', async () => undefined);
    await r2.start();
    await new Promise((res) => setTimeout(res, 10));
    expect((await r2.finish())!.thumb).toBe('LIVE');
  });
  it('limit: stops by itself at 2 min and reports it', async () => {
    const m = mk();
    const r = new VnoteRecorder(m.deps, async () => undefined);
    const ended = vi.fn();
    r.onEnded = ended;
    await r.start();
    const limit = m.timers.find((x) => x.ms === MAX_VNOTE_SEC * 1000);
    expect(limit).toBeTruthy();
    m.advance(120_000);
    limit!.cb();
    expect(ended).toHaveBeenCalledWith('limit');
    const out = await r.finish(); // called while the final data is still on the way
    expect(out).not.toBeNull(); // regression: the limit used to lose the take
    expect(out!.blob.size).toBe(3000);
    expect(out!.duration).toBe(120);
    expect(m.stream.tracks.every((t) => t.stopped)).toBe(true);
  });
  it('cancel and an interruption (track ended) release every track', async () => {
    const a = mk();
    const r = new VnoteRecorder(a.deps, async () => undefined);
    await r.start();
    r.cancel();
    expect(a.stream.tracks.every((t) => t.stopped)).toBe(true);
    expect(await r.finish()).toBeNull();
    const b = mk();
    const r2 = new VnoteRecorder(b.deps, async () => undefined);
    const ended = vi.fn();
    r2.onEnded = ended;
    await r2.start();
    b.stream.tracks[0]!.onended!(); // camera taken by another app
    expect(ended).toHaveBeenCalledWith('interrupted');
    const kept = await r2.finish();
    expect(kept?.blob.size).toBe(3000); // the interrupted take is kept for review
    expect(b.stream.tracks.every((t) => t.stopped)).toBe(true);
  });
  it('permission denied leaves nothing open; a failing MediaRecorder after the stream opened still stops the tracks', async () => {
    const d = mk({ getUserMedia: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); }) });
    await expect(new VnoteRecorder(d.deps).start()).rejects.toMatchObject({ name: 'NotAllowedError' });
    const e = mk({ MediaRecorder: class { constructor() { throw new Error('bad options'); } static isTypeSupported = () => true } as never });
    await expect(new VnoteRecorder(e.deps).start()).rejects.toThrow('bad options');
    expect(e.stream.tracks.every((t) => t.stopped)).toBe(true);
  });
  it('an mp4 encoder that claims support but fails falls back to the next container', async () => {
    FakeRecorder.supported = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp8,opus'];
    const m = mk();
    const r = new VnoteRecorder(m.deps, async () => undefined);
    await r.start();
    expect(FakeRecorder.last.opts.mimeType).toBe('video/mp4;codecs=avc1.42E01E,mp4a.40.2');
    FakeRecorder.last.onerror!();
    expect(FakeRecorder.last.opts.mimeType).toBe('video/webm;codecs=vp8,opus');
    FakeRecorder.supported = ['video/webm;codecs=vp8,opus'];
  });
});

describe('first-frame poster', () => {
  it('avgLuma: black is 0, white is ~255', () => {
    expect(avgLuma(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]))).toBe(0);
    expect(avgLuma(new Uint8ClampedArray([255, 255, 255, 255]))).toBeGreaterThan(254);
  });
  it('waits 600 ms, retries every 150 ms while dark, stops once lit', async () => {
    const waits: number[] = [];
    const lumas = [3, 5, 40];
    let i = 0;
    await waitBrightFrame(() => lumas[i++]!, async (ms) => void waits.push(ms));
    expect(waits).toEqual([600, 150, 150]);
    expect(i).toBe(3);
  });
  it('gives up after 1.5 s of darkness and still returns', async () => {
    const waits: number[] = [];
    await waitBrightFrame(() => 0, async (ms) => void waits.push(ms));
    expect(waits[0]).toBe(600);
    expect(waits.slice(1).reduce((a, b) => a + b, 0)).toBe(1500);
  });
  it('encodes q0.7, falls back to q0.5 when over 2900 chars, none when still over', () => {
    const url = (n: number) => 'data:image/jpeg;base64,' + 'A'.repeat(n);
    const qs: number[] = [];
    const mk = (sizes: number[]) => ({ toDataURL: (_t: string, q: number) => (qs.push(q), url(sizes[qs.length - 1]!)) });
    expect(encodeThumb(mk([2900, 0]))).toHaveLength(2900);
    expect(qs).toEqual([0.7]);
    qs.length = 0;
    expect(encodeThumb(mk([3500, 2000]))).toHaveLength(2000);
    expect(qs).toEqual([0.7, 0.5]);
    qs.length = 0;
    expect(encodeThumb(mk([3500, 3100]))).toBeUndefined();
    expect(encodeThumb({ toDataURL: () => 'data:image/png;base64,AA' })).toBeUndefined();
  });
});

describe('zoom and facing logic', () => {
  it('clampZoom keeps 1x..max and survives NaN', () => {
    expect(clampZoom(0.4)).toBe(1);
    expect(clampZoom(2)).toBe(2);
    expect(clampZoom(9)).toBe(MAX_SOFT_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(7, 1, 5)).toBe(5);
  });
  it('pinchZoom scales by the finger distance and clamps', () => {
    expect(pinchZoom(1, 100, 200)).toBe(2);
    expect(pinchZoom(2, 100, 50)).toBe(1);
    expect(pinchZoom(2, 100, 1000)).toBe(MAX_SOFT_ZOOM);
    expect(pinchZoom(2, 0, 100)).toBe(2);
  });
  it('cropRect is the centred square, shrinking with zoom', () => {
    expect(cropRect(640, 480, 1)).toEqual({ sx: 80, sy: 0, s: 480 });
    expect(cropRect(640, 480, 2)).toEqual({ sx: 200, sy: 120, s: 240 });
    expect(cropRect(480, 640, 0.5)).toEqual({ sx: 0, sy: 80, s: 480 }); // never zooms out
  });
  it('otherFacing toggles', () => {
    expect(otherFacing('user')).toBe('environment');
    expect(otherFacing('environment')).toBe('user');
  });
});

describe('VnoteRecorder camera flip and zoom', () => {
  type T = FakeTrack & { settings: Record<string, unknown>; caps?: Record<string, unknown>; applied: unknown[]; dispatchEvent: (e: Event) => boolean };
  const track = (kind: string, settings: Record<string, unknown> = {}, caps?: Record<string, unknown>): T => {
    const t = new FakeTrack(kind) as T;
    t.settings = { width: 480, height: 480, ...settings };
    if (caps) t.caps = caps;
    t.applied = [];
    t.getSettings = () => t.settings as never;
    (t as unknown as { getCapabilities: () => unknown }).getCapabilities = () => t.caps ?? {};
    (t as unknown as { applyConstraints: (c: unknown) => Promise<void> }).applyConstraints = async (c) => void t.applied.push(c);
    t.dispatchEvent = () => true;
    return t;
  };
  const stream = (...tracks: FakeTrack[]) => ({ getTracks: () => tracks, getVideoTracks: () => tracks.filter((x) => x.kind === 'video'), getAudioTracks: () => tracks.filter((x) => x.kind === 'audio') }) as unknown as MediaStream;
  function setup(opts: { cams?: number; hw?: boolean; backFails?: boolean } = {}) {
    const front = track('video', { facingMode: 'user' }, opts.hw ? { zoom: { min: 1, max: 4 } } : undefined);
    const mic = track('audio');
    const cam = stream(front, mic);
    const back = track('video', { facingMode: 'environment' });
    const m = mk();
    const gum = vi.fn(async (c: MediaStreamConstraints) => {
      if (c.audio) return cam;
      const f = (c.video as { facingMode: { exact: string } }).facingMode.exact;
      if (f === 'environment') {
        if (opts.backFails) throw new Error('Overconstrained');
        return stream(back);
      }
      return stream(track('video', { facingMode: 'user' }));
    });
    const comp = { stream: stream(track('video'), mic), setSource: vi.fn(), setZoom: vi.fn(), dispose: vi.fn() } as unknown as Comp & { setSource: ReturnType<typeof vi.fn>; setZoom: ReturnType<typeof vi.fn> };
    const makeComp = vi.fn(() => comp);
    Object.defineProperty(navigator, 'mediaDevices', { value: { getSupportedConstraints: () => ({ facingMode: true }) }, configurable: true });
    const r = new VnoteRecorder({ ...m.deps, getUserMedia: gum }, async () => undefined, async () => undefined, makeComp, async () => opts.cams ?? 2);
    return { r, front, back, comp, gum, makeComp, mic };
  }
  it('two cameras: records the composed stream, flips to the back camera and releases the front one', async () => {
    const s = setup();
    await s.r.start();
    expect(s.makeComp).toHaveBeenCalledTimes(1);
    expect(s.r.liveStream).toBe(s.comp.stream);
    expect(FakeRecorder.last.stream).toBe(s.comp.stream); // ONE recorder on the composed stream
    expect(s.r.canFlip).toBe(true);
    expect(s.r.facing).toBe('user');
    const rec = FakeRecorder.last;
    expect(await s.r.flip()).toBe(true);
    expect(s.r.facing).toBe('environment');
    expect(s.front.stopped).toBe(true);
    expect(s.comp.setSource).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.last).toBe(rec); // no new MediaRecorder
    expect(rec.state).toBe('recording');
    expect(await s.r.flip()).toBe(true);
    expect(s.r.facing).toBe('user');
  });
  it('a flip that fails (no such camera) restores the old one and hides the button', async () => {
    const s = setup({ backFails: true });
    await s.r.start();
    expect(await s.r.flip()).toBe(false);
    expect(s.r.facing).toBe('user');
    expect(s.r.canFlip).toBe(false);
    expect(s.comp.setSource).toHaveBeenCalledTimes(1); // the reopened front camera
    expect(await s.r.flip()).toBe(false);
  });
  it('one camera: no flip; no hardware zoom -> software zoom through the compositor', async () => {
    const s = setup({ cams: 1 });
    await s.r.start();
    expect(s.r.canFlip).toBe(false);
    expect(s.r.canZoom).toBe(true);
    expect(s.r.zoomMax).toBe(MAX_SOFT_ZOOM);
    expect(s.r.setZoom(9)).toBe(MAX_SOFT_ZOOM);
    expect(s.comp.setZoom).toHaveBeenCalledWith(MAX_SOFT_ZOOM);
    expect(s.r.setZoom(0.2)).toBe(1);
  });
  it('one camera with hardware zoom: recorded directly, zoom through applyConstraints', async () => {
    const s = setup({ cams: 1, hw: true });
    await s.r.start();
    expect(s.makeComp).not.toHaveBeenCalled();
    expect(s.r.zoomMax).toBe(4);
    expect(s.r.setZoom(2.5)).toBe(2.5);
    expect(s.front.applied).toEqual([{ advanced: [{ zoom: 2.5 }] }]);
    expect(s.r.setZoom(50)).toBe(4);
  });
  it('finish and cancel release the real camera and the compositor', async () => {
    const s = setup();
    await s.r.start();
    s.r.cancel();
    expect(s.front.stopped).toBe(true);
    expect(s.mic.stopped).toBe(true);
    expect(s.comp.dispose).toHaveBeenCalled();
    expect(await s.r.flip()).toBe(false);
  });
});
