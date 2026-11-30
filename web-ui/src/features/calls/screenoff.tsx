/**
 * Screen-off mode for audio calls. Honest: the browser has NO proximity sensor and NO way to switch the screen off, so this is a
 * manual / idle mode: a black layer that swallows touches (a cheek cannot hang up or mute) and wakes only on a deliberate press-and-hold.
 * The Screen Wake Lock stays on (wakelock.ts) so the phone does not sleep and kill the call.
 */
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { ct } from './strings';

export const IDLE_MS = 6000;
export const HOLD_MS = 600;
const MOVE_PX = 14;

/** True while the black layer is shown (module state: it survives the call screen being closed and reopened). */
export const screenOff = signal(false);

export interface Timers {
  set: (f: () => void, ms: number) => unknown;
  clear: (h: unknown) => void;
}
const realTimers: Timers = { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** Fires `fire` after `ms` without `poke()`; `poke()` restarts the countdown, `stop()` cancels it. */
export class IdleTimer {
  private h: unknown = null;
  constructor(
    private readonly ms: number,
    private readonly fire: () => void,
    private readonly timers: Timers = realTimers,
  ) {}
  poke(): void {
    this.stop();
    this.h = this.timers.set(() => {
      this.h = null;
      this.fire();
    }, this.ms);
  }
  stop(): void {
    if (this.h !== null) this.timers.clear(this.h);
    this.h = null;
  }
}

export const coarsePointer = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

const ACTIVITY = ['pointerdown', 'pointermove', 'touchstart', 'keydown', 'wheel'] as const;

/** Enters screen-off after IDLE_MS without interaction while `enabled`. Inputs inside `root` count as interaction. */
export function useAutoScreenOff(root: { current: HTMLElement | null }, enabled: boolean): void {
  useEffect(() => {
    const r = root.current;
    if (!enabled || !r) return;
    const it = new IdleTimer(IDLE_MS, () => (screenOff.value = true));
    const poke = (): void => it.poke();
    it.poke();
    for (const ev of ACTIVITY) r.addEventListener(ev, poke, { capture: true, passive: true });
    return () => {
      it.stop();
      for (const ev of ACTIVITY) r.removeEventListener(ev, poke, { capture: true });
    };
  }, [enabled]);
}

/** Black, touch-swallowing. Leaves only by press-and-hold (HOLD_MS) or Enter/Escape on a keyboard. Nothing else reaches the call buttons. */
export function ScreenOffLayer({ onWake }: { onWake: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const cancel = (): void => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return cancel;
  }, []);
  const swallow = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      ref={ref}
      class="call-screenoff"
      role="button"
      tabIndex={0}
      aria-label={ct('holdToWake')}
      onPointerDown={(e) => {
        swallow(e);
        if (hold.current) return cancel(); // a second finger or a palm: never wakes
        hold.current = {
          x: e.clientX,
          y: e.clientY,
          timer: setTimeout(() => {
            hold.current = null;
            onWake();
          }, HOLD_MS),
        };
      }}
      onPointerMove={(e) => {
        const h = hold.current;
        if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > MOVE_PX) cancel();
      }}
      onPointerUp={(e) => (swallow(e), cancel())}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onClick={swallow}
      onDblClick={swallow}
      onContextMenu={swallow}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          swallow(e);
          onWake();
        } else swallow(e); // every other key (Tab included) stays on the layer
      }}
    >
      <span class="call-screenoff-hint">{ct('holdToWake')}</span>
    </div>
  );
}
