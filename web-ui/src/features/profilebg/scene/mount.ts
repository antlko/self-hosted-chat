/**
 * Mounts one seasonal profile background on a canvas (ADR-016). LAZY chunk: ProfileHero fetches it only when a `pf-*` id is drawn. The sky is CSS and
 * already on screen; this paints the scene in front of it. The canvas is sized to its box x devicePixelRatio (<= 2, <= MAX_PIXELS), the loop runs at
 * 30 fps only while `watchFx` says so (motion allowed, page visible, on screen), otherwise the still frame (t = STILL_T) stays. `data-fx` on the
 * canvas reads `run` / `still` (measurements and tests).
 */
import { FxLoop } from '../../wallpaper/fx/loop';
import { watchFx } from '../../wallpaper/fx/watch';
import { canonSeasonBg } from '../../../engine/profilebg';
import { createScene, seedOf, STILL_T, type MkSprite, type Scene } from './seasons';

export const SEASON_FPS = 30;
export const MAX_PIXELS = 600_000;
export const MAX_DPR = 2;

/** Canvas pixel size of a css box: dpr <= 2, then shrunk to at most MAX_PIXELS. */
export function sceneSize(cssW: number, cssH: number, dpr: number): { w: number; h: number } {
  let k = Math.min(Math.max(dpr || 1, 1), MAX_DPR);
  const px = cssW * cssH * k * k;
  if (px > MAX_PIXELS) k *= Math.sqrt(MAX_PIXELS / px);
  return { w: Math.max(1, Math.round(cssW * k)), h: Math.max(1, Math.round(cssH * k)) };
}

const mkSprite: MkSprite = (w, h, paint) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const g = c.getContext('2d');
  if (g) paint(g);
  return c;
};

const isDark = (): boolean => {
  const t = document.documentElement.getAttribute('data-theme');
  if (t) return t === 'dark';
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
};

export interface SeasonMountOpts {
  /** The element whose box sizes the canvas and whose visibility gates the loop. */
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  id: string;
  /** A thumbnail: the still frame only, never loops (it still follows the theme kind). */
  still?: boolean;
}

export function mountSeason(o: SeasonMountOpts): () => void {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = o.canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  let scene: Scene | null = null;
  const build = (): void => {
    const r = o.host.getBoundingClientRect();
    const s = sceneSize(r.width || 360, r.height || 200, window.devicePixelRatio || 1);
    if (scene && o.canvas.width === s.w && o.canvas.height === s.h) return;
    o.canvas.width = s.w;
    o.canvas.height = s.h;
    scene = createScene(o.id, s.w, s.h, isDark(), seedOf(canonSeasonBg(o.id)), mkSprite);
  };
  const paint = (t: number, dt: number): void => {
    if (!ctx || !scene) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, o.canvas.width, o.canvas.height);
    scene.draw(ctx, t, dt);
  };
  const loop = new FxLoop((t, dt) => paint(t + STILL_T, dt), undefined, SEASON_FPS);
  build();
  paint(STILL_T, 0);
  o.canvas.dataset.fx = 'still';

  let ro: ResizeObserver | undefined;
  let mo: MutationObserver | undefined;
  const redraw = (force: boolean): void => {
    if (force) scene = null;
    build();
    if (!loop.running) paint(STILL_T, 0);
  };
  // the theme kind changed (an explicit choice or the system's): rebuild with the other look, thumbnails too
  const onKind = (): void => redraw(true);
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  mq?.addEventListener?.('change', onKind);
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(onKind);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  const stopKind = (): void => {
    mo?.disconnect();
    mq?.removeEventListener?.('change', onKind);
  };
  if (o.still) return stopKind; // a thumbnail: the still frame only, never loops

  const stopWatch = watchFx(o.host, (run) => {
    loop.setRunning(run);
    o.canvas.dataset.fx = run ? 'run' : 'still';
  });
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => redraw(false));
    ro.observe(o.host);
  }
  return () => {
    loop.stop();
    stopWatch();
    ro?.disconnect();
    stopKind();
  };
}
