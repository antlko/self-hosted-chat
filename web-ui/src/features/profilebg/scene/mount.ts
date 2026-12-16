/**
 * Mounts one seasonal profile background on a canvas (ADR-016). LAZY chunk: ProfileHero fetches it only when a `pf-*` id is drawn. The sky is CSS and
 * already on screen; this paints the scene in front of it. The canvas is sized to its box x devicePixelRatio (<= 2, <= MAX_PIXELS), the loop runs at
 * 30 fps only while `watchFx` says so (motion allowed, page visible, on screen), otherwise the still frame (t = STILL_T) stays. `data-fx` on the
 * canvas reads `run` / `still` (measurements and tests).
 */
import { FxLoop } from '../../wallpaper/fx/loop';
import { watchFx } from '../../wallpaper/fx/watch';
import { canonSeasonBg } from '../../../engine/profilebg';
import { fallOver, GROUND_NOM } from './kit';
import { createScene, seedOf, STILL_T, type Lay, type MkSprite, type Scene } from './seasons';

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
  /** The host is taller than the scene by the CSS variable `--ph-over` (px): the scene is built for the upper part, only falling things continue into the rest and fade out. */
  over?: boolean;
}

export function mountSeason(o: SeasonMountOpts): () => void {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = o.canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  let scene: Scene | null = null;
  let skyOnly = false;
  let overPx = 0; // canvas pixels of the overhang under the scene box
  let layKey = ''; // the ground strip the scene was built for
  let fade: CanvasGradient | null = null; // erases the overhang towards its bottom edge (one fillRect a frame, no CSS mask on a moving canvas)
  const build = (): void => {
    const r = o.host.getBoundingClientRect();
    const hh = r.height || 200;
    const s = sceneSize(r.width || 360, hh, window.devicePixelRatio || 1);
    let ov = 0;
    if (o.over) {
      const css = parseFloat(getComputedStyle(o.host).getPropertyValue('--ph-over')) || 0;
      if (css > 0 && hh > css * 1.5) ov = Math.round((css * s.h) / hh); // not laid out yet (or a tiny box): no overhang
    }
    // the ground strip (CSS px, set per header variant in profilebg.css) and the fade of the header's bottom edge, in canvas pixels; none (a tile) = the default strip
    const gCss = parseFloat(getComputedStyle(o.host).getPropertyValue('--ph-ground')) || 0;
    const sCss = parseFloat(getComputedStyle(o.host).getPropertyValue('--ph-soft')) || 0;
    const k = s.h / hh;
    // `--ph-ground: 0px` set on purpose = a SKY-ONLY header (chat list, drawer): the scene is built taller by a nominal strip that lies below the canvas and is never seen
    skyOnly = gCss === 0 && getComputedStyle(o.host).getPropertyValue('--ph-ground').trim() !== '';
    const lay: Lay | undefined = skyOnly
      ? { g: Math.round(GROUND_NOM * k), soft: 0 }
      : gCss > 0 && hh > gCss * 1.5
        ? { g: Math.round(gCss * k), soft: Math.round(sCss * k) }
        : undefined;
    const lk = lay ? `${lay.g}/${lay.soft}/${skyOnly ? 's' : ''}` : '';
    if (scene && o.canvas.width === s.w && o.canvas.height === s.h && ov === overPx && lk === layKey) return;
    o.canvas.width = s.w;
    o.canvas.height = s.h;
    overPx = ov;
    layKey = lk;
    scene = createScene(o.id, s.w, skyOnly && lay ? s.h + lay.g + Math.round(24 * k) : s.h - ov, isDark(), seedOf(canonSeasonBg(o.id)), mkSprite, lay);
    fade = null;
    if (ov > 0 && ctx) {
      const g = ctx.createLinearGradient(0, s.h - ov, 0, s.h);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.35, 'rgba(0,0,0,0.6)');
      g.addColorStop(1, 'rgba(0,0,0,1)');
      fade = g;
    }
  };
  const paint = (t: number, dt: number): void => {
    if (!ctx || !scene) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, o.canvas.width, o.canvas.height);
    fallOver.px = skyOnly ? 0 : overPx;
    try {
      scene.draw(ctx, t, dt);
    } finally {
      fallOver.px = 0;
    }
    if (fade) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = fade;
      ctx.fillRect(0, o.canvas.height - overPx, o.canvas.width, overPx);
      ctx.globalCompositeOperation = 'source-over';
    }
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
