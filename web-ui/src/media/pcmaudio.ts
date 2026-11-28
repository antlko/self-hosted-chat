/** AudioLike over WebAudio for decoded PCM: same surface as <audio> so the voice bubble and Player stay unchanged. */
import type { AudioLike } from './player';
import type { Pcm } from './opusFallback';

interface Ctx {
  currentTime: number;
  destination: unknown;
  createBuffer(ch: number, len: number, rate: number): { copyToChannel(d: Float32Array, c: number): void; duration: number };
  createBufferSource(): { buffer: unknown; playbackRate: { value: number }; connect(d: unknown): void; start(when: number, offset: number): void; stop(): void; onended: (() => void) | null };
  resume?(): Promise<void>;
}

export class PcmAudio implements AudioLike {
  src = '';
  duration: number;
  paused = true;
  private rate = 1;
  private offset = 0; // seconds into the clip at anchor
  private anchor = 0; // ctx time at anchor
  private node?: ReturnType<Ctx['createBufferSource']>;
  private buf: ReturnType<Ctx['createBuffer']>;
  private h = new Map<string, (() => void)[]>();
  constructor(
    private readonly ctx: Ctx,
    pcm: Pcm,
  ) {
    this.buf = ctx.createBuffer(pcm.channels.length, pcm.channels[0]!.length, pcm.sampleRate);
    pcm.channels.forEach((d, i) => this.buf.copyToChannel(d, i));
    this.duration = pcm.duration;
  }
  addEventListener(t: string, cb: () => void): void {
    this.h.set(t, [...(this.h.get(t) ?? []), cb]);
  }
  private emit(t: string): void {
    for (const f of this.h.get(t) ?? []) f();
  }
  canPlayType(): string {
    return 'maybe';
  }
  get playbackRate(): number {
    return this.rate;
  }
  set playbackRate(r: number) {
    if (!this.paused) this.offset = this.currentTime; // re-anchor so position stays continuous
    this.anchor = this.ctx.currentTime;
    this.rate = r;
    if (this.node) this.node.playbackRate.value = r;
  }
  get currentTime(): number {
    if (this.paused) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.anchor) * this.rate);
  }
  set currentTime(t: number) {
    this.offset = Math.max(0, Math.min(this.duration, t));
    if (!this.paused) this.start();
  }
  private start(): void {
    this.stopNode();
    const n = this.ctx.createBufferSource();
    n.buffer = this.buf;
    n.playbackRate.value = this.rate;
    n.connect(this.ctx.destination);
    this.anchor = this.ctx.currentTime;
    n.onended = () => {
      if (this.node !== n) return; // replaced by a seek
      this.node = undefined;
      this.paused = true;
      this.offset = 0;
      this.emit('ended');
    };
    this.node = n;
    n.start(0, this.offset);
  }
  private stopNode(): void {
    const n = this.node;
    this.node = undefined;
    if (n) {
      n.onended = null;
      try {
        n.stop();
      } catch {
        /* not started */
      }
    }
  }
  async play(): Promise<void> {
    await this.ctx.resume?.();
    if (this.offset >= this.duration) this.offset = 0;
    this.paused = false;
    this.start();
    this.emit('playing');
  }
  pause(): void {
    if (this.paused) return;
    this.offset = this.currentTime;
    this.paused = true;
    this.stopNode();
    this.emit('pause');
  }
}
