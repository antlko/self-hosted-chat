/** One shared <audio> for all voice bubbles: only one plays at a time; iOS gesture unlock; speed cycle; scrub maths. */
import { signal } from '@preact/signals';
import { onLock } from '../app/lockCleanup';
import { purgeHooks } from './cache';

export const RATES = [1, 1.5, 2] as const;
export const nextRate = (r: number): number => RATES[(RATES.findIndex((x) => x === r) + 1) % RATES.length]!;

/** Fraction 0..1 of the waveform under the pointer (RTL aware). */
export function scrubFraction(clientX: number, left: number, width: number, rtl = false): number {
  if (width <= 0) return 0;
  const f = (clientX - left) / width;
  return Math.max(0, Math.min(1, rtl ? 1 - f : f));
}

/** Which of the n bars are "played" at a position. */
export const playedBars = (pos: number, dur: number, n: number): number => (dur > 0 ? Math.min(n, Math.floor((pos / dur) * n + 1e-6)) : 0);

export interface AudioLike {
  src: string;
  currentTime: number;
  duration: number;
  playbackRate: number;
  paused: boolean;
  play(): Promise<void>;
  pause(): void;
  canPlayType(t: string): string;
  addEventListener(t: string, cb: () => void): void;
  load?(): void;
}

export interface PlayerState {
  id: string | null;
  playing: boolean;
  pos: number;
  dur: number;
  rate: number;
  /** the browser refused the media (decode error / unsupported container) */
  error: string | null;
}
const initial: PlayerState = { id: null, playing: false, pos: 0, dur: 0, rate: 1, error: null };

export function canPlayMime(a: Pick<AudioLike, 'canPlayType'>, mime: string): boolean {
  return a.canPlayType(mime) !== '' || a.canPlayType(mime.split(';')[0]!) !== '';
}

export class Player {
  readonly state = signal<PlayerState>(initial);
  private a?: AudioLike;
  private raf = 0;
  private silent?: string;
  constructor(
    private readonly make: () => AudioLike,
    private readonly raf2: { request(cb: () => void): number; cancel(id: number): void } = { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) },
    private readonly silentUrl?: () => string,
  ) {}

  private audio(): AudioLike {
    if (!this.a) this.wire((this.a = this.make()));
    return this.a;
  }

  private wire(a: AudioLike): void {
    {
      a.addEventListener('ended', () => {
        this.stopTick();
        this.patch({ playing: false, pos: 0 });
        a.currentTime = 0;
      });
      a.addEventListener('pause', () => {
        this.stopTick();
        if (this.state.peek().playing && !a.paused) return;
        this.patch({ playing: false });
      });
      a.addEventListener('playing', () => {
        this.patch({ playing: true, error: null });
        this.tick();
      });
      a.addEventListener('timeupdate', () => this.sync());
      a.addEventListener('durationchange', () => this.sync());
      a.addEventListener('error', () => this.a === a && this.patch({ playing: false, error: 'decode' })); // a dropped element (reset) may still report
    }
  }

  private pcm = false;
  /** Play decoded PCM through WebAudio (fallback for containers <audio> cannot play). Same state machine, same bubble. */
  async playAlt(id: string, alt: AudioLike, durationHint: number, from = 0): Promise<void> {
    const cur = this.state.peek();
    if (cur.id === id && this.pcm && this.a) return this.play(id, '', durationHint, from);
    this.a?.pause();
    this.stopTick();
    this.pcm = true;
    this.wire((this.a = alt));
    this.state.value = { ...cur, id, playing: false, pos: 0, dur: alt.duration || durationHint, error: null };
    return this.play(id, '', durationHint, from);
  }

  private patch(p: Partial<PlayerState>): void {
    this.state.value = { ...this.state.peek(), ...p };
  }
  private sync(): void {
    const a = this.a;
    if (!a) return;
    this.patch({ pos: a.currentTime || 0, dur: Number.isFinite(a.duration) ? a.duration : this.state.peek().dur });
  }
  private tick(): void {
    this.stopTick();
    const loop = () => {
      this.sync();
      if (this.state.peek().playing) this.raf = this.raf2.request(loop);
    };
    this.raf = this.raf2.request(loop);
  }
  private stopTick(): void {
    if (this.raf) this.raf2.cancel(this.raf);
    this.raf = 0;
  }

  /**
   * Call synchronously from the tap handler BEFORE any await: iOS only lets an element play later (after the download) if it was
   * started inside a user gesture.
   */
  unlock(): void {
    const a = this.audio();
    if (!a.src && this.silentUrl) {
      this.silent = this.silentUrl();
      a.src = this.silent;
      void a.play().catch(() => undefined);
    }
  }

  isCurrent(id: string): boolean {
    return this.state.peek().id === id;
  }

  /** Start `id` from `url` (pauses whatever played before). `from` is a 0..1 fraction. */
  async play(id: string, url: string, durationHint: number, from = 0): Promise<void> {
    if (this.pcm && url) {
      this.pcm = false; // leaving the fallback: back to a real <audio>
      this.a?.pause();
      this.a = undefined;
    }
    const a = this.audio();
    const cur = this.state.peek();
    if (cur.id !== id && url) {
      a.pause();
      this.stopTick();
      a.src = url;
      a.playbackRate = cur.rate;
      this.state.value = { ...cur, id, playing: false, pos: 0, dur: durationHint, error: null };
    }
    const startAt = from * (this.state.peek().dur || durationHint);
    if (startAt > 0) a.currentTime = startAt;
    a.playbackRate = this.state.peek().rate;
    try {
      await a.play();
    } catch {
      this.patch({ playing: false, error: 'play' });
    }
  }

  pause(): void {
    this.a?.pause();
    this.patch({ playing: false });
  }

  isAlt(): boolean {
    return this.pcm;
  }

  toggle(id: string, url: string, durationHint: number): Promise<void> {
    if (this.state.peek().id === id && this.state.peek().playing) {
      this.pause();
      return Promise.resolve();
    }
    return this.play(id, url, durationHint);
  }

  seek(id: string, fraction: number, durationHint: number): void {
    const a = this.a;
    if (!a || this.state.peek().id !== id) return;
    const dur = this.state.peek().dur || durationHint;
    a.currentTime = Math.max(0, Math.min(1, fraction)) * dur;
    this.sync();
  }

  cycleRate(): void {
    const rate = nextRate(this.state.peek().rate);
    if (this.a) this.a.playbackRate = rate;
    this.patch({ rate });
  }

  /** Stop and forget (chat closed / media evicted / app locked): pauses, lets go of the media (the element's blob: URL, decoded PCM) and drops the element. */
  reset(): void {
    const a = this.a;
    this.a = undefined; // before touching it: its late 'error' (empty src) must not reach the state
    this.pcm = false;
    this.stopTick();
    if (a) {
      a.pause();
      try {
        a.src = '';
        a.load?.();
      } catch {
        /* a fake / already torn down element */
      }
    }
    this.state.value = { ...initial, rate: this.state.peek().rate };
  }
}

/** 0.1 s of silence as a WAV blob URL (data: is not allowed by our CSP media-src). */
export function silentWavUrl(): string {
  const n = 800;
  const b = new Uint8Array(44 + n * 2);
  const dv = new DataView(b.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => b.set([c.charCodeAt(0)], o + i));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true);
  dv.setUint32(28, 16000, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

let shared: Player | undefined;
export function player(): Player {
  shared ??= new Player(() => new Audio() as unknown as AudioLike, undefined, silentWavUrl);
  return shared;
}

/** Stops the shared player if it exists (and, with an id, only when it plays that media). Never creates it. */
export function resetPlayer(id?: string): void {
  if (shared && (id === undefined || shared.isCurrent(id))) shared.reset();
}
onLock(() => resetPlayer());
purgeHooks.add((id) => resetPlayer(id)); // delete-for-everyone of the playing voice message stops it
