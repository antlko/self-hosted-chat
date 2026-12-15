/**
 * Mounts one animated background (ADR-016) on a preset's art: an overlay canvas for the effect and, for effects whose mesh drifts, the mesh
 * canvas(es) repainted by the same loop. Lazy chunk (only fetched when an animated preset is drawn). The loop runs ONLY while `fxRunning` says
 * so: motion allowed, normal-effects device, page visible, canvas on screen, local switch on; otherwise the still frame stays. Every change of
 * those conditions (media query, visibilitychange, IntersectionObserver, the switch) re-evaluates at once and cancels the pending frame.
 * `data-fx` on the overlay reads `run` / `still` (conditions) and `data-frames` / `data-ms` count drawn frames and their draw time (measurements).
 */
import { lowFx } from '../../../app/lowfx';
import { MESH, meshPixels, putPixels, animatePref, ANIM_EVENT } from '../mesh';
import { FxLoop, fxRunning, realClock, type Clock, type FxConditions } from './loop';
import { createEffect, isFxId, overlaySize, type Effect } from './effects';

/** The moment (seconds) of the still frame: some stars lit, flakes in the air, waves mid-way. */
export const STILL_T = 3;

export interface FxMountOpts {
  host: HTMLElement;
  /** The mesh canvas(es) the effect may repaint (the masked one and, in dark with a pattern, its dimmed twin). */
  meshes: readonly HTMLCanvasElement[];
  overlay: HTMLCanvasElement;
  id: string;
  colors: readonly string[];
  dark: boolean;
  /** A thumbnail: draw the still frame only, never loop, never listen. */
  still?: boolean;
  clock?: Clock;
}
export interface FxMount {
  stop(): void;
  loop: FxLoop;
  conditions(): FxConditions;
}

const reduceQuery = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null);

export function mountFx(o: FxMountOpts): FxMount | null {
  if (!isFxId(o.id)) return null;
  const id = o.id;
  const ctx = (() => {
    try {
      return o.overlay.getContext('2d');
    } catch {
      return null;
    }
  })();
  let effect: Effect | null = null;
  const scratch = new Uint8ClampedArray(MESH * MESH * 4);
  const paintMesh = (phase: number): void => {
    const bytes = meshPixels(o.colors, phase, MESH, scratch);
    for (const m of o.meshes) putPixels(m, bytes);
  };
  const size = (): void => {
    const r = o.host.getBoundingClientRect();
    const s = overlaySize(r.width || 360, r.height || 640);
    if (o.overlay.width !== s.w || o.overlay.height !== s.h || !effect) {
      o.overlay.width = s.w;
      o.overlay.height = s.h;
      effect = createEffect(id, s.w, s.h, o.dark);
    }
  };
  const drawStill = (): void => {
    size();
    if (ctx && effect) effect.draw(ctx, STILL_T, 0);
    if (effect && effect.drift > 0) paintMesh(0);
  };
  const loop = new FxLoop(
    (t, dt) => {
      if (!effect || !ctx) return;
      effect.draw(ctx, t + STILL_T, dt);
      if (effect.drift > 0) paintMesh((t + STILL_T) * effect.drift);
      o.overlay.dataset.frames = String(loop.frames + 1);
      o.overlay.dataset.ms = loop.drawMs.toFixed(1);
    },
    o.clock ?? realClock,
  );
  drawStill();
  o.overlay.dataset.fx = 'still';
  o.overlay.dataset.frames = '0'; // a canvas reused for another effect counts from zero
  o.overlay.dataset.ms = '0';
  if (o.still) return { stop: () => undefined, loop, conditions: () => ({ reduced: true, lowfx: false, hidden: false, visible: false, pref: false }) };

  let visible = typeof IntersectionObserver === 'undefined'; // without an observer: assume visible
  const cond = (): FxConditions => ({
    reduced: reduceQuery()?.matches ?? false,
    lowfx: lowFx(),
    hidden: typeof document !== 'undefined' && document.hidden,
    visible,
    pref: animatePref(),
  });
  const apply = (): void => {
    const run = fxRunning(cond());
    if (run && !loop.running) {
      size();
      // continue from the still frame's phase
    }
    loop.setRunning(run);
    o.overlay.dataset.fx = run ? 'run' : 'still';
  };
  const mq = reduceQuery();
  mq?.addEventListener?.('change', apply);
  document.addEventListener('visibilitychange', apply);
  window.addEventListener(ANIM_EVENT, apply);
  let io: IntersectionObserver | undefined;
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? false;
      apply();
    });
    io.observe(o.overlay);
  }
  let ro: ResizeObserver | undefined;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      effect = null;
      if (loop.running) size();
      else drawStill();
    });
    ro.observe(o.host);
  }
  apply();
  return {
    loop,
    conditions: cond,
    stop() {
      loop.stop();
      mq?.removeEventListener?.('change', apply);
      document.removeEventListener('visibilitychange', apply);
      window.removeEventListener(ANIM_EVENT, apply);
      io?.disconnect();
      ro?.disconnect();
    },
  };
}
