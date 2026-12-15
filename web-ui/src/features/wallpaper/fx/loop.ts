import type { AnimPref } from '../mesh';

/**
 * When an animated background may run (ADR-016), and the frame-capped loop that runs it. The rules are pure so they are tested without a
 * browser; the loop takes an injectable clock. A background that may not run shows its still frame (drawn once by the caller).
 */
export interface FxConditions {
  /** `prefers-reduced-motion: reduce` (the system or "remove animations" on a phone). */
  reduced: boolean;
  /** `<html data-lowfx>`: a weak device or the user asked for less transparency (app/lowfx.ts). */
  lowfx: boolean;
  /** `document.hidden`: the tab or the window is not shown. */
  hidden: boolean;
  /** The canvas is on screen (an IntersectionObserver; false for display:none, scrolled away, another screen on top). */
  visible: boolean;
  /** The local "Animate background" switch: auto / on / off. */
  pref: AnimPref;
}
/** Motion allowed by the switch: "on" overrides the system's reduce-motion and low-effects mode, "auto" respects them, "off" never. */
export const animateAllowed = (pref: AnimPref, reduced: boolean, lowfx: boolean): boolean => pref === 'on' || (pref === 'auto' && !reduced && !lowfx);
/** True only when motion is allowed and the page is shown and the canvas is on screen. */
export const fxRunning = (c: FxConditions): boolean => animateAllowed(c.pref, c.reduced, c.lowfx) && !c.hidden && c.visible;

export interface Clock {
  raf(cb: (t: number) => void): number;
  caf(id: number): void;
  now(): number;
}
export const realClock: Clock = { raf: (cb) => requestAnimationFrame(cb), caf: (id) => cancelAnimationFrame(id), now: () => performance.now() };

/** Frames per second the background is drawn at (the display may call us at 60/120 Hz: the extra ticks are skipped). */
export const FX_FPS = 30;
/** A long gap (a stalled tab, a debugger) never makes the effect jump: dt is clamped. */
export const MAX_DT = 0.1;

/**
 * Calls `frame(t, dt)` at most `fps` times a second while `running`; `t` is the time spent RUNNING (pauses do not advance it). `setRunning(false)`
 * cancels the pending frame at once: nothing is scheduled while stopped. `frames` and `drawMs` count what was drawn (measurements).
 */
export class FxLoop {
  frames = 0;
  drawMs = 0;
  private id: number | undefined;
  private t = 0;
  private last = 0;
  private on = false;
  constructor(
    private readonly frame: (t: number, dt: number) => void,
    private readonly clock: Clock = realClock,
    readonly fps: number = FX_FPS,
  ) {}
  get running(): boolean {
    return this.on;
  }
  setRunning(run: boolean): void {
    if (run === this.on) return;
    this.on = run;
    if (run) {
      this.last = this.clock.now();
      this.id = this.clock.raf(this.tick);
    } else if (this.id !== undefined) {
      this.clock.caf(this.id);
      this.id = undefined;
    }
  }
  stop(): void {
    this.setRunning(false);
  }
  private tick = (): void => {
    this.id = undefined;
    if (!this.on) return;
    const now = this.clock.now();
    const gap = now - this.last;
    if (gap >= 1000 / this.fps - 2) {
      const dt = Math.min(MAX_DT, gap / 1000);
      this.t += dt;
      this.last = now;
      const t0 = this.clock.now();
      this.frame(this.t, dt);
      this.frames++;
      this.drawMs += this.clock.now() - t0;
    }
    this.id = this.clock.raf(this.tick);
  };
}
