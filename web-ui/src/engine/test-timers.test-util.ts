/** Test clock for the profile trickle: short timers stay real, long ones (>= 2.5 s) are held and fired by advance(). */
import type { Timers } from './util';

/** Real timers for everything short; timers of >= 2.5 s (the trickle's 3 s start, 10 s gap and 5 min pause) are held and fired by advance(). */
export class TestTimers implements Timers {
  held: { due: number; fn: () => void }[] = [];
  skew = 0;
  now = (): number => Date.now() + this.skew;
  setTimeout(fn: () => void, ms: number): unknown {
    if (ms < 2500) return globalThis.setTimeout(fn, ms);
    const h = { due: this.skew + ms, fn };
    this.held.push(h);
    return h;
  }
  clearTimeout(h: unknown): void {
    const i = this.held.indexOf(h as never);
    if (i >= 0) this.held.splice(i, 1);
    else globalThis.clearTimeout(h as number);
  }
  setInterval(fn: () => void, ms: number): unknown {
    return globalThis.setInterval(fn, ms);
  }
  clearInterval(h: unknown): void {
    globalThis.clearInterval(h as number);
  }
  /** Moves the clock forward, firing the held timers that fall due, in order. */
  async advance(ms: number): Promise<void> {
    const target = this.skew + ms;
    for (;;) {
      const next = this.held.filter((h) => h.due <= target).sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      this.held.splice(this.held.indexOf(next), 1);
      this.skew = Math.max(this.skew, next.due);
      next.fn();
      await new Promise((r) => setTimeout(r, 15)); // let the async step the timer started run to its first await-free point
    }
    this.skew = target;
  }
}
