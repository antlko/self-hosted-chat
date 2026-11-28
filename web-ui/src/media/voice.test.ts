import { describe, expect, it, vi } from 'vitest';
import { sanitizeFileName, fileKind, formatBytes, formatDuration } from './filename';
import { Sha256, sha256 } from './sha256';
import { CANCEL_PX, LOCK_PX, MAX_VOICE_SEC, TAP_MS, VOICE_BITRATE, VoiceRecorder, baseMime, bucketize, idle, pickMime, step, type Gesture, type GEvent, type RecorderDeps } from './voice';

describe('recorder format selection', () => {
  const only = (...ok: string[]) => (t: string) => ok.includes(t);
  it('prefers mp4/AAC whenever recordable, falls back to webm/opus, else browser default', () => {
    expect(pickMime(only('audio/webm;codecs=opus', 'audio/mp4'))).toBe('audio/mp4'); // Chrome 126+
    expect(pickMime(only('audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus'))).toBe('audio/mp4;codecs=mp4a.40.2');
    expect(pickMime(only('audio/mp4'))).toBe('audio/mp4'); // Safari 16.4
    expect(pickMime(only('audio/webm;codecs=opus', 'audio/webm'))).toBe('audio/webm;codecs=opus'); // old Android
    expect(pickMime(only('audio/webm'))).toBe('audio/webm');
    expect(pickMime(only())).toBe('');
    expect(pickMime(undefined)).toBe('');
    expect(pickMime(() => { throw new Error('x'); })).toBe('');
    expect(baseMime('audio/webm;codecs=opus')).toBe('audio/webm');
  });
});

describe('waveform buckets', () => {
  it('always 64 buckets in 8..255, normalised to the peak', () => {
    const w = bucketize(Array.from({ length: 1000 }, (_, i) => (i % 100) / 200));
    expect(w).toHaveLength(64);
    expect(Math.max(...w)).toBe(255);
    expect(Math.min(...w)).toBeGreaterThanOrEqual(8);
    expect(bucketize([])).toEqual(new Array(64).fill(8));
    expect(bucketize([0.5])).toHaveLength(64);
    expect(bucketize(new Array(10).fill(0))).toEqual(new Array(64).fill(8));
  });
});

// ---- mock MediaRecorder / getUserMedia ------------------------------------------------------------------------------
class FakeTrack { stopped = false; onended: (() => void) | null = null; stop() { this.stopped = true; } }
class FakeStream { tracks = [new FakeTrack()]; getTracks() { return this.tracks; } }
class FakeRecorder {
  static supported: string[] = ['audio/webm;codecs=opus'];
  static instances: FakeRecorder[] = [];
  static isTypeSupported = (t: string) => FakeRecorder.supported.includes(t);
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public stream: FakeStream, public opts: { mimeType?: string; audioBitsPerSecond?: number }) { this.mimeType = opts.mimeType ?? ''; FakeRecorder.instances.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([new Uint8Array(3000)]) }); this.onstop?.(); }
}
class FakeAudioContext {
  static last: FakeAudioContext;
  closed = false;
  state = 'running';
  onstatechange: (() => void) | null = null;
  constructor() { FakeAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
  createMediaStreamSource() { return { connect() {} }; }
  createAnalyser() { return { fftSize: 0, getByteTimeDomainData(b: Uint8Array) { b.fill(200); } }; }
}
function mkDeps(over: Partial<RecorderDeps> = {}) {
  let t = 0;
  const stream = new FakeStream();
  const deps = {
    getUserMedia: vi.fn(async () => stream as unknown as MediaStream),
    MediaRecorder: FakeRecorder as unknown as RecorderDeps['MediaRecorder'],
    AudioContext: FakeAudioContext as unknown as RecorderDeps['AudioContext'],
    now: () => t,
    setInterval: (cb: () => void, ms: number) => window.setInterval(cb, ms),
    clearInterval: (id: number) => window.clearInterval(id),
    setTimeout: (cb: () => void, ms: number) => window.setTimeout(cb, ms),
    clearTimeout: (id: number) => window.clearTimeout(id),
    ...over,
  } satisfies RecorderDeps;
  return { deps, stream, advance: (ms: number) => { t += ms; } };
}

describe('VoiceRecorder (mock MediaRecorder)', () => {
  it('an encoder that claims support but fails (mp4 in some Chromium builds) falls back to the next container', async () => {
    FakeRecorder.supported = ['audio/mp4', 'audio/webm;codecs=opus'];
    FakeRecorder.instances = [];
    const m = mkDeps();
    const r = new VoiceRecorder(m.deps);
    await r.start();
    expect(FakeRecorder.instances[0]!.opts.mimeType).toBe('audio/mp4');
    const ended = vi.fn();
    r.onEnded = ended;
    FakeRecorder.instances[0]!.onerror!();
    expect(FakeRecorder.instances).toHaveLength(2);
    expect(FakeRecorder.instances[1]!.opts.mimeType).toBe('audio/webm;codecs=opus');
    expect(ended).not.toHaveBeenCalled();
    m.advance(2500);
    const out = await r.finish();
    expect(out?.mime).toBe('audio/webm;codecs=opus');
    expect(m.stream.tracks[0]!.stopped).toBe(true);
  });

  it('asks for mono processed audio at 24 kbps in the chosen container, and releases everything on finish', async () => {
    FakeRecorder.supported = ['audio/mp4', 'audio/webm;codecs=opus'];
    const m = mkDeps();
    const r = new VoiceRecorder(m.deps);
    await r.start();
    expect(m.deps.getUserMedia).toHaveBeenCalledWith({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    expect(FakeRecorder.instances.at(-1)!.opts).toEqual({ audioBitsPerSecond: VOICE_BITRATE, mimeType: 'audio/mp4' });
    m.advance(4200);
    const out = (await r.finish())!;
    expect(out.mime).toBe('audio/mp4');
    expect(out.duration).toBeCloseTo(4.2, 1);
    expect(out.waveform).toHaveLength(64);
    expect(out.blob.size).toBe(3000);
    expect(m.stream.tracks.every((t) => t.stopped)).toBe(true); // mic released
    expect(FakeAudioContext.last.closed).toBe(true);
    expect(await r.finish()).toEqual(out); // idempotent
  });

  it('cancel discards the data and releases the mic', async () => {
    FakeRecorder.supported = ['audio/webm;codecs=opus'];
    const m = mkDeps();
    const r = new VoiceRecorder(m.deps);
    await r.start();
    r.cancel();
    expect(m.stream.tracks[0]!.stopped).toBe(true);
    expect(FakeAudioContext.last.closed).toBe(true);
    expect(await r.finish()).toBeNull();
    r.cancel(); // idempotent
  });

  it('permission denied: rejects and leaves nothing open', async () => {
    const m = mkDeps({ getUserMedia: vi.fn(async () => { throw new DOMException('no', 'NotAllowedError'); }) });
    await expect(new VoiceRecorder(m.deps).start()).rejects.toMatchObject({ name: 'NotAllowedError' });
  });

  it('a failure after the mic opened (e.g. MediaRecorder rejects the options) still stops the tracks', async () => {
    const m = mkDeps({ MediaRecorder: class { constructor() { throw new Error('NotSupported'); } } as unknown as RecorderDeps['MediaRecorder'] });
    await expect(new VoiceRecorder(m.deps).start()).rejects.toThrow('NotSupported');
    expect(m.stream.tracks[0]!.stopped).toBe(true);
  });

  it('an interruption (track ended: phone call, Siri) stops, keeps what was recorded and tells the UI', async () => {
    const m = mkDeps();
    const r = new VoiceRecorder(m.deps);
    const ended = vi.fn();
    r.onEnded = ended;
    await r.start();
    m.advance(3000);
    m.stream.tracks[0]!.onended!();
    expect(ended).toHaveBeenCalledWith('interrupted');
    expect(m.stream.tracks[0]!.stopped).toBe(true);
    const out = await r.finish();
    expect(out?.duration).toBeCloseTo(3, 0);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('AudioContext "interrupted" state (iOS) is treated the same', async () => {
    const m = mkDeps();
    const r = new VoiceRecorder(m.deps);
    const ended = vi.fn();
    r.onEnded = ended;
    await r.start();
    FakeAudioContext.last.state = 'interrupted';
    FakeAudioContext.last.onstatechange!();
    expect(ended).toHaveBeenCalledWith('interrupted');
  });

  it('stops by itself at 15 minutes', async () => {
    vi.useFakeTimers();
    try {
      const m = mkDeps({ setTimeout: (cb, ms) => setTimeout(cb, ms) as unknown as number, clearTimeout: (id) => clearTimeout(id), setInterval: (cb, ms) => setInterval(cb, ms) as unknown as number, clearInterval: (id) => clearInterval(id) });
      const r = new VoiceRecorder(m.deps);
      const ended = vi.fn();
      r.onEnded = ended;
      await r.start();
      m.advance(MAX_VOICE_SEC * 1000 + 5000);
      vi.advanceTimersByTime(MAX_VOICE_SEC * 1000 + 100);
      expect(ended).toHaveBeenCalledWith('limit');
      const out = await r.finish();
      expect(out!.duration).toBeLessThanOrEqual(MAX_VOICE_SEC);
      expect(m.stream.tracks[0]!.stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('works without an AudioContext (flat waveform, still records)', async () => {
    const m = mkDeps({ AudioContext: undefined });
    const r = new VoiceRecorder(m.deps);
    await r.start();
    m.advance(2000);
    const out = await r.finish();
    expect(out!.waveform).toEqual(new Array(64).fill(8));
  });
});

describe('gesture state machine', () => {
  const run = (events: GEvent[], start: Gesture = idle()) => {
    let g = start;
    const fx: (string | null)[] = [];
    for (const e of events) {
      const r = step(g, e);
      g = r.g;
      if (r.effect) fx.push(r.effect);
    }
    return { g, fx };
  };
  it('hold: down -> ready -> release sends', () => {
    const r = run([{ t: 'down', at: 0, x: 100, y: 100 }, { t: 'ready', at: 50 }, { t: 'move', x: 90, y: 100 }, { t: 'up', at: 2000 }]);
    expect(r.fx).toEqual(['open', 'send']);
    expect(r.g.phase).toBe('idle');
  });
  it('slide left past the threshold cancels; a partial slide does not', () => {
    let r = run([{ t: 'down', at: 0, x: 200, y: 100 }, { t: 'ready', at: 50 }, { t: 'move', x: 200 - CANCEL_PX / 2, y: 100 }]);
    expect(r.g.cancel).toBeCloseTo(0.5);
    r = run([{ t: 'down', at: 0, x: 200, y: 100 }, { t: 'ready', at: 50 }, { t: 'move', x: 200 - CANCEL_PX, y: 100 }]);
    expect(r.fx).toEqual(['open', 'cancel']);
    expect(r.g.phase).toBe('idle');
    // slide back before releasing: recording continues
    r = run([{ t: 'down', at: 0, x: 200, y: 100 }, { t: 'ready', at: 50 }, { t: 'move', x: 150, y: 100 }, { t: 'move', x: 200, y: 100 }, { t: 'up', at: 3000 }]);
    expect(r.fx).toEqual(['open', 'send']);
  });
  it('slide up locks', () => {
    const r = run([{ t: 'down', at: 0, x: 100, y: 200 }, { t: 'ready', at: 50 }, { t: 'move', x: 100, y: 200 - LOCK_PX }, { t: 'up', at: 3000 }]);
    expect(r.g.phase).toBe('locked');
    expect(r.fx).toEqual(['open']);
  });
  it('tap locks (quick release), then send / trash buttons decide', () => {
    let r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'ready', at: 40 }, { t: 'up', at: TAP_MS - 50 }]);
    expect(r.g.phase).toBe('locked');
    expect(run([{ t: 'send' }], r.g).fx).toEqual(['send']);
    expect(run([{ t: 'trash' }], r.g).fx).toEqual(['cancel']);
    // released BEFORE the mic opened (slow getUserMedia), still a tap
    r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'up', at: 100 }, { t: 'ready', at: 300 }]);
    expect(r.g.phase).toBe('locked');
    // long press released before the mic opened: nothing is recorded
    r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'up', at: 1200 }, { t: 'ready', at: 1300 }]);
    expect(r.g.phase).toBe('idle');
    expect(r.fx).toEqual(['open', 'discard']);
  });
  it('a permission prompt that swallowed the pointerup does not leave the user stuck in hold', () => {
    const r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'ready', at: 3500 }]);
    expect(r.g.phase).toBe('locked');
    // a merely slow microphone open (600 ms) with the finger still down stays a normal hold
    expect(run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'ready', at: 600 }]).g.phase).toBe('hold');
  });
  it('pointercancel while holding keeps the recording (locked); failure resets', () => {
    expect(run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'ready', at: 40 }, { t: 'pointercancel' }]).g.phase).toBe('locked');
    const r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'failed' }]);
    expect(r.g.phase).toBe('idle');
    expect(r.fx).toEqual(['open', 'discard']);
  });
  it('interruption moves recording phases to review (send/trash still available)', () => {
    const r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'ready', at: 40 }, { t: 'up', at: 100 }, { t: 'ended' }]);
    expect(r.g.phase).toBe('review');
    expect(run([{ t: 'send' }], r.g).fx).toEqual(['send']);
  });
  it('ignores a second down while busy', () => {
    const r = run([{ t: 'down', at: 0, x: 0, y: 0 }, { t: 'down', at: 5, x: 0, y: 0 }]);
    expect(r.fx).toEqual(['open']);
  });
});

describe('sha256', () => {
  it('matches WebCrypto for many sizes and split points', async () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000, 65552]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255);
      const want = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      expect(Array.from(sha256(data)), `n=${n}`).toEqual(Array.from(want));
      const h = new Sha256();
      for (let o = 0; o < n; o += 37) h.update(data.subarray(o, Math.min(n, o + 37)));
      expect(Array.from(h.digest())).toEqual(Array.from(want));
    }
  });
});

describe('file names', () => {
  it('neutralises path tricks, bidi overrides, control chars and reserved names', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('.._.._etc_passwd'.replace(/^\.+/, ''));
    expect(sanitizeFileName('C:\\Windows\\evil.exe')).toBe('C__Windows_evil.exe');
    expect(sanitizeFileName('photo\u202Egpj.exe')).toBe('photo_gpj.exe');
    expect(sanitizeFileName('a\u0000b\nc.txt')).toBe('a_b_c.txt');
    expect(sanitizeFileName('  ...hidden. ')).toBe('hidden');
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFileName('')).toBe('file');
    expect(sanitizeFileName('////')).toBe('file');
    expect(sanitizeFileName('ы'.repeat(300) + '.pdf').length).toBeLessThanOrEqual(120);
    expect(sanitizeFileName('ы'.repeat(300) + '.pdf').endsWith('.pdf')).toBe(true);
    expect(sanitizeFileName('Отчёт 2024.pdf')).toBe('Отчёт 2024.pdf');
  });
  it('kinds and sizes', () => {
    expect(fileKind('application/pdf', 'x')).toBe('pdf');
    expect(fileKind('', 'a.zip')).toBe('archive');
    expect(fileKind('image/png', 'a')).toBe('image');
    expect(fileKind('application/octet-stream', 'a.bin')).toBe('other');
    expect(formatBytes(1_234_567, 'en')).toBe('1.2 MB');
    expect(formatBytes(999, 'en')).toBe('999 B');
    expect(formatDuration(75.4)).toBe('1:15');
  });
});
