/**
 * Voice recording (docs/MEDIA.md): MediaRecorder with a runtime-chosen container, 24 kbps mono, <= 15 min, live levels, 64-bucket
 * waveform. All browser objects are injected so the format choice, cleanup and interruption handling are testable.
 */
export const MAX_VOICE_SEC = 15 * 60;
export const MIN_VOICE_SEC = 1;
export const VOICE_BITRATE = 24_000;
export const WAVE_BUCKETS = 64;
/** how long finish() waits for the recorder's final data after stop() before it settles with what it has: 3 s, plus 100 ms per recorded second (a long take flushes more), at most 15 s */
export const STOP_WAIT_MS = 3000;
export const stopWaitMs = (recordedSec: number): number => Math.min(15_000, STOP_WAIT_MS + Math.max(0, recordedSec) * 100);

/** What differs between a voice message and a round video: constraints, containers, bitrates, limit. Everything else (cleanup, interruption, fallback) is shared. */
export interface RecProfile {
  constraints: MediaStreamConstraints;
  candidates: readonly string[];
  fallbackMime: string;
  bitrates: Pick<MediaRecorderOptions, 'audioBitsPerSecond' | 'videoBitsPerSecond'>;
  maxSec: number;
  /** level meter (voice only) */
  analyser: boolean;
}

// mp4/AAC first: every browser that can record it can also play it (iOS included); webm/opus only where mp4 recording is missing (old Android)
const CANDIDATES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

export const VOICE_PROFILE: RecProfile = {
  constraints: { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
  candidates: CANDIDATES,
  fallbackMime: 'audio/webm',
  bitrates: { audioBitsPerSecond: VOICE_BITRATE },
  maxSec: MAX_VOICE_SEC,
  analyser: true,
};

/** First supported container: audio/mp4 (AAC) when recordable (Safari, Chrome 126+, new Android), else webm/opus. '' = browser default. */
export function pickMime(isTypeSupported: ((t: string) => boolean) | undefined, skip: readonly string[] = [], candidates: readonly string[] = CANDIDATES): string {
  if (!isTypeSupported) return '';
  for (const m of candidates) {
    if (skip.includes(m)) continue;
    try {
      if (isTypeSupported(m)) return m;
    } catch {
      /* some engines throw on odd strings */
    }
  }
  return '';
}

/** Mime for the message: drop parameters the player does not need? No - keep them: canPlayType uses the codecs hint. */
export const baseMime = (m: string): string => m.split(';')[0]!.trim().toLowerCase();

/** Reduce level samples (0..1) to `n` buckets of 0..255 (peak per bucket, normalised so the loudest bucket reaches 255, quiet floor 8). */
export function bucketize(levels: readonly number[], n = WAVE_BUCKETS): number[] {
  const out = new Array<number>(n).fill(0);
  if (!levels.length) return out.map(() => 8);
  for (let b = 0; b < n; b++) {
    const from = Math.floor((b * levels.length) / n);
    const to = Math.max(from + 1, Math.floor(((b + 1) * levels.length) / n));
    let peak = 0;
    for (let i = from; i < Math.min(to, levels.length); i++) peak = Math.max(peak, levels[i]!);
    out[b] = peak;
  }
  const max = Math.max(...out, 1e-6);
  return out.map((v) => Math.max(8, Math.min(255, Math.round((v / max) * 255))));
}

export interface RecorderDeps {
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  MediaRecorder: { new (s: MediaStream, o?: MediaRecorderOptions): MediaRecorder; isTypeSupported?: (t: string) => boolean };
  AudioContext?: { new (): AudioContext };
  now(): number;
  setInterval(cb: () => void, ms: number): number;
  clearInterval(id: number): void;
  setTimeout(cb: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export const browserRecorderDeps = (): RecorderDeps => ({
  getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
  MediaRecorder: window.MediaRecorder,
  AudioContext: window.AudioContext ?? (window as unknown as { webkitAudioContext?: { new (): AudioContext } }).webkitAudioContext,
  now: () => performance.now(),
  setInterval: (cb, ms) => window.setInterval(cb, ms),
  clearInterval: (id) => window.clearInterval(id),
  setTimeout: (cb, ms) => window.setTimeout(cb, ms),
  clearTimeout: (id) => window.clearTimeout(id),
});

export interface Recording {
  blob: Blob;
  mime: string;
  duration: number;
  waveform: number[];
}

export type StopReason = 'user' | 'limit' | 'interrupted';

export class VoiceRecorder {
  mime = '';
  private stream?: MediaStream;
  private rec?: MediaRecorder;
  private ctx?: AudioContext;
  private analyser?: AnalyserNode;
  private chunks: Blob[] = [];
  private levels: number[] = [];
  private startedAt = -1;
  private sampleTimer = 0;
  private limitTimer = 0;
  private buf?: Uint8Array<ArrayBuffer>;
  private done = false;
  /** stop() was requested and the recorder has not fired `onstop` yet: its last `dataavailable` is still on the way (spec: `state` is already 'inactive' now) */
  private stopping = false;
  private stopWatch = 0;
  private resolvers: ((r: Recording | null) => void)[] = [];
  /** live level 0..1 and elapsed seconds, ~16x/s */
  onLevel?: (level: number, elapsedSec: number) => void;
  /** recording ended by itself (15 min limit, mic taken by a call, track ended): the partial recording is available through `finish()` */
  onEnded?: (why: StopReason) => void;

  constructor(
    private readonly d: RecorderDeps,
    private readonly p: RecProfile = VOICE_PROFILE,
  ) {}

  /** The live capture stream while recording (the round-video preview), else undefined. */
  get liveStream(): MediaStream | undefined {
    return this.stream;
  }

  /** Opens the device and starts. MUST be called from a user gesture. Throws the getUserMedia error (NotAllowedError, NotFoundError...). */
  async start(): Promise<void> {
    const stream = await this.d.getUserMedia(this.p.constraints);
    this.stream = stream;
    try {
      this.begin(stream);
      for (const t of stream.getTracks()) t.onended = () => this.end('interrupted'); // iOS: phone call / Siri / another app takes the mic
      if (this.p.analyser) this.setupAnalyser(stream);
      this.startedAt = this.d.now();
      this.sampleTimer = this.d.setInterval(() => this.sample(), 60);
      this.limitTimer = this.d.setTimeout(() => this.end('limit'), this.p.maxSec * 1000);
    } catch (e) {
      this.release();
      throw e;
    }
  }

  private tried: string[] = [];
  /** Creates + starts a MediaRecorder. Some engines claim mp4 support but fail to initialise the encoder: on an early error the next container is tried. */
  private begin(stream: MediaStream): void {
    const requested = pickMime(this.d.MediaRecorder.isTypeSupported?.bind(this.d.MediaRecorder), this.tried, this.p.candidates);
    const opts: MediaRecorderOptions = { ...this.p.bitrates };
    if (requested) opts.mimeType = requested;
    const rec = new this.d.MediaRecorder(stream, opts);
    this.rec = rec;
    this.mime = rec.mimeType || requested || this.p.fallbackMime;
    this.chunks = [];
    rec.ondataavailable = (e) => {
      if (this.rec === rec && e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    rec.onerror = () => {
      if (this.rec !== rec) return;
      if (requested && this.elapsed < 2 && this.chunks.length === 0 && pickMime(this.d.MediaRecorder.isTypeSupported?.bind(this.d.MediaRecorder), [...this.tried, requested], this.p.candidates)) {
        this.tried.push(requested);
        rec.ondataavailable = rec.onerror = rec.onstop = null;
        try {
          if (rec.state !== 'inactive') rec.stop();
        } catch {
          /* already dead */
        }
        this.begin(stream);
        return;
      }
      this.end('interrupted');
    };
    rec.onstop = () => {
      if (this.rec === rec) this.settle();
    };
    rec.start();
  }

  private setupAnalyser(stream: MediaStream): void {
    try {
      if (!this.d.AudioContext) return;
      this.ctx = new this.d.AudioContext();
      void this.ctx.resume?.().catch(() => undefined);
      const src = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      src.connect(this.analyser); // not connected to the destination: no echo
      this.buf = new Uint8Array(this.analyser.fftSize);
      this.ctx.onstatechange = () => {
        if ((this.ctx?.state as string) === 'interrupted') this.end('interrupted');
      };
    } catch {
      this.analyser = undefined; // the waveform degrades to a flat line; recording still works
    }
  }

  get elapsed(): number {
    return this.startedAt >= 0 ? Math.max(0, (this.d.now() - this.startedAt) / 1000) : 0;
  }

  private sample(): void {
    let level = 0;
    if (this.analyser && this.buf) {
      this.analyser.getByteTimeDomainData(this.buf);
      let sum = 0;
      for (let i = 0; i < this.buf.length; i++) {
        const v = (this.buf[i]! - 128) / 128;
        sum += v * v;
      }
      level = Math.min(1, Math.sqrt(sum / this.buf.length) * 3);
    }
    this.levels.push(level);
    this.onLevel?.(level, this.elapsed);
  }

  /** Stops (idempotent) and resolves with the recording, or null when nothing usable exists. */
  finish(): Promise<Recording | null> {
    if (this.done && !this.rec) return Promise.resolve(this.result ?? null);
    return new Promise((res) => {
      this.resolvers.push(res); // every caller gets the result, also a second finish() during the same stop
      this.stopRecorder();
    });
  }
  private result?: Recording | null;
  private duration = 0;

  private stopRecorder(): void {
    if (!this.duration) this.duration = this.elapsed;
    this.d.clearInterval(this.sampleTimer);
    this.d.clearTimeout(this.limitTimer);
    if (this.stopping) return; // a stop is already under way (limit, interruption): onstop settles with the data that is still coming
    const r = this.rec;
    if (r && r.state !== 'inactive') {
      this.stopping = true;
      try {
        r.stop(); // dataavailable + onstop arrive LATER -> settle()
        // an engine that never fires onstop must not hang the take forever
        this.stopWatch = this.d.setTimeout(() => this.settle(), stopWaitMs(this.duration));
        return;
      } catch {
        this.stopping = false;
      }
    }
    this.settle();
  }

  private settle(): void {
    if (this.done && this.result !== undefined && !this.resolvers.length) return;
    this.stopping = false;
    this.d.clearTimeout(this.stopWatch);
    this.release();
    const blob = new Blob(this.chunks, { type: this.mime });
    this.result = blob.size > 0 ? { blob, mime: this.mime, duration: Math.min(this.duration || this.elapsed, this.p.maxSec), waveform: bucketize(this.levels) } : null;
    this.done = true;
    const rs = this.resolvers;
    this.resolvers = [];
    for (const r of rs) r(this.result);
  }

  private end(why: StopReason): void {
    if (this.done) return;
    this.stopRecorder();
    this.onEnded?.(why);
  }

  /** Discards everything and releases the microphone. Idempotent. */
  cancel(): void {
    this.chunks = [];
    this.levels = [];
    this.done = true;
    this.result = null;
    this.stopping = false;
    this.d.clearTimeout(this.stopWatch);
    this.d.clearInterval(this.sampleTimer);
    this.d.clearTimeout(this.limitTimer);
    const r = this.rec;
    if (r) {
      r.ondataavailable = null;
      r.onstop = null;
      r.onerror = null;
      try {
        if (r.state !== 'inactive') r.stop();
      } catch {
        /* already stopped */
      }
    }
    this.release();
    const rs = this.resolvers;
    this.resolvers = [];
    for (const r of rs) r(null);
  }

  /** Stops every track (the mic / camera indicator goes off), closes the audio graph. */
  private release(): void {
    for (const t of this.stream?.getTracks() ?? []) {
      t.onended = null;
      try {
        t.stop();
      } catch {
        /* ignore */
      }
    }
    this.stream = undefined;
    const c = this.ctx;
    this.ctx = undefined;
    this.analyser = undefined;
    if (c) {
      c.onstatechange = null;
      void c.close?.().catch(() => undefined);
    }
    this.rec = undefined;
  }
}

// ---- gesture state machine (tap switches mode / hold records / slide-to-cancel / slide-up-to-lock) ----------------

/** A press shorter than this is a tap (switches mic <-> camera); the device is opened only once the press has lasted this long. */
export const HOLD_MS = 250;
/** More movement than this before HOLD_MS: not a tap and not a hold (a drag or scroll): the press is dropped, nothing opens. */
export const TAP_MOVE_PX = 10;
/** getUserMedia slower than this means a permission prompt (a slow device open is well below it). */
export const PROMPT_MS = 1500;
export const CANCEL_PX = 90;
export const LOCK_PX = 70;

export type Phase = 'idle' | 'press' | 'starting' | 'hold' | 'locked' | 'review';
export interface Gesture {
  phase: Phase;
  downAt: number;
  x0: number;
  y0: number;
  /** pointer released while the device was still opening */
  upAt: number | null;
  /** the pointer was cancelled by the system (permission prompt, scroll takeover) while the device was opening */
  lost: boolean;
  /** keyboard press (Space held): the recording starts locked, the key release is irrelevant */
  kbd: boolean;
  /** 0..1 how far the slide-to-cancel went */
  cancel: number;
  lock: number;
}
/** arm: start the HOLD_MS timer. tap: switch the mode. abort: stop the timer, nothing else. open/send/cancel/discard: recorder actions. */
export type Effect = 'arm' | 'tap' | 'abort' | 'open' | 'send' | 'cancel' | 'discard' | null;
export type GEvent =
  | { t: 'down'; at: number; x: number; y: number; kbd?: boolean }
  | { t: 'hold' }
  | { t: 'move'; x: number; y: number }
  | { t: 'up'; at: number }
  | { t: 'pointercancel' }
  | { t: 'ready'; at: number }
  | { t: 'failed' }
  | { t: 'send' }
  | { t: 'trash' }
  | { t: 'ended' };

export const idle = (): Gesture => ({ phase: 'idle', downAt: 0, x0: 0, y0: 0, upAt: null, lost: false, kbd: false, cancel: 0, lock: 0 });
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const toLocked = (g: Gesture): Gesture => ({ ...g, phase: 'locked', cancel: 0, lock: 0 });

/** Pure transition function; `effect` tells the controller what to do. `rtl` flips the cancel direction. */
export function step(g: Gesture, e: GEvent, rtl = false): { g: Gesture; effect: Effect } {
  switch (e.t) {
    case 'down':
      if (g.phase !== 'idle') return { g, effect: null };
      return { g: { ...idle(), phase: 'press', downAt: e.at, x0: e.x, y0: e.y, kbd: !!e.kbd }, effect: 'arm' };
    case 'hold':
      // the timer fired and the press is still on: only now is the device opened
      return g.phase === 'press' ? { g: { ...g, phase: 'starting' }, effect: 'open' } : { g, effect: null };
    case 'move': {
      if (g.kbd) return { g, effect: null }; // the pointer is only hovering
      if (g.phase === 'press') return Math.hypot(e.x - g.x0, e.y - g.y0) >= TAP_MOVE_PX ? { g: idle(), effect: 'abort' } : { g, effect: null };
      if (g.phase !== 'hold') return { g, effect: null };
      const dx = (rtl ? 1 : -1) * (e.x - g.x0);
      const dy = g.y0 - e.y;
      const cancel = clamp01(dx / CANCEL_PX);
      const lock = clamp01(dy / LOCK_PX);
      if (cancel >= 1) return { g: idle(), effect: 'cancel' };
      if (lock >= 1) return { g: toLocked(g), effect: null };
      return { g: { ...g, cancel, lock }, effect: null };
    }
    case 'up':
      if (g.phase === 'press') return e.at - g.downAt < HOLD_MS ? { g: idle(), effect: 'tap' } : { g: idle(), effect: 'abort' };
      if (g.kbd) return { g, effect: null };
      if (g.phase === 'starting') return { g: { ...g, upAt: e.at }, effect: null };
      if (g.phase === 'hold') return { g: idle(), effect: 'send' };
      return { g, effect: null };
    case 'pointercancel':
      if (g.phase === 'press') return { g: idle(), effect: 'abort' };
      if (g.phase === 'hold') return { g: toLocked(g), effect: null }; // keep the recording, let the user decide
      if (g.phase === 'starting') return { g: { ...g, lost: true }, effect: null };
      return { g, effect: null };
    case 'ready': {
      if (g.phase !== 'starting') return { g, effect: null };
      if (g.kbd || g.lost) return { g: toLocked(g), effect: null };
      // released while the device was opening: nothing was recorded
      if (g.upAt !== null) return { g: idle(), effect: 'discard' };
      // pointer still down. A long wait means a permission prompt ate the pointerup: lock so that the user is never stuck.
      return { g: { ...g, phase: e.at - g.downAt > PROMPT_MS ? 'locked' : 'hold' }, effect: null };
    }
    case 'failed':
      return { g: idle(), effect: 'discard' };
    case 'send':
      return g.phase === 'locked' || g.phase === 'review' ? { g: idle(), effect: 'send' } : { g, effect: null };
    case 'trash':
      return g.phase === 'idle' ? { g, effect: null } : { g: idle(), effect: 'cancel' };
    case 'ended':
      return g.phase === 'hold' || g.phase === 'locked' ? { g: { ...g, phase: 'review', cancel: 0, lock: 0 }, effect: null } : { g, effect: null };
  }
}
