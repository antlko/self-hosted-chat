import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lay } from './seasons';

const calls: { id: string; w: number; h: number; lay?: Lay }[] = [];
vi.mock('./seasons', async (orig) => {
  const m = await orig<typeof import('./seasons')>();
  return {
    ...m,
    createScene: (id: string, w: number, h: number, dark: boolean, seed: number, mk: Parameters<typeof m.createScene>[5], lay?: Lay) => {
      calls.push({ id, w, h, lay });
      return m.createScene(id, w, h, dark, seed, mk, lay);
    },
  };
});
const { mountSeason } = await import('./mount');

const g = { addColorStop: () => undefined };
const ctx = new Proxy({ createLinearGradient: () => g, createRadialGradient: () => g } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined), set: (t, k: string, v) => ((t[k] = v), true) });
const realGetContext = HTMLCanvasElement.prototype.getContext;
let vars: Record<string, string> = {};
beforeEach(() => {
  calls.length = 0;
  vars = {};
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ getPropertyValue: (n: string) => vars[n] ?? '' }) as unknown as CSSStyleDeclaration);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  HTMLCanvasElement.prototype.getContext = realGetContext;
});

function host(width: number, height: number) {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => ({ width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({}) });
  return { el, canvas: document.createElement('canvas') };
}

describe('mountSeason hands the ground strip of the header to the scene', () => {
  it('reads --ph-ground and --ph-soft (CSS px) and gives them to the scene in canvas pixels', () => {
    vars = { '--ph-ground': '60px', '--ph-soft': '14px' };
    const { el, canvas } = host(375, 215);
    mountSeason({ host: el, canvas, id: 'pf-winter-2', still: true })();
    expect(calls).toHaveLength(1);
    expect(canvas.width).toBe(750); // dpr 2
    expect(calls[0]!.lay).toEqual({ g: 120, soft: 28 });
  });
  it('with an overhang the scene is built for the header only, and the strip is measured against the whole box', () => {
    vars = { '--ph-ground': '60px', '--ph-soft': '14px', '--ph-over': '72px' };
    const { el, canvas } = host(375, 287); // header 215 + overhang 72
    mountSeason({ host: el, canvas, id: 'pf-summer-1', still: true, over: true })();
    expect(calls[0]!.h).toBe(430); // 215 css px * 2
    expect(canvas.height).toBe(574); // 287 * 2
    expect(calls[0]!.lay).toEqual({ g: 120, soft: 28 });
  });
  it('a sky-only header (--ph-ground: 0px, the chat list) builds the scene taller by a nominal strip below the canvas', () => {
    vars = { '--ph-ground': '0px', '--ph-soft': '14px', '--ph-over': '12px' };
    const { el, canvas } = host(375, 215);
    mountSeason({ host: el, canvas, id: 'pf-winter-2', still: true, over: true })();
    expect(canvas.height).toBe(430);
    expect(calls[0]!.lay).toEqual({ g: 88, soft: 0 }); // 44 css px * 2
    expect(calls[0]!.h).toBe(430 + 88 + 48); // the strip starts 24 css px below the canvas, so nothing of it (a low cloud) peeks out
  });
  it('a card has no fade: --ph-soft 0 gives soft 0', () => {
    vars = { '--ph-ground': '52px', '--ph-soft': '0px' };
    const { el, canvas } = host(343, 300);
    mountSeason({ host: el, canvas, id: 'pf-autumn-1', still: true })();
    expect(calls[0]!.lay).toEqual({ g: 104, soft: 0 });
  });
  it('a picker tile (no --ph-ground) and a box too small for a strip use the scene default', () => {
    const { el, canvas } = host(120, 90);
    mountSeason({ host: el, canvas, id: 'pf-spring-3', still: true })();
    expect(calls[0]!.lay).toBeUndefined();
    vars = { '--ph-ground': '60px', '--ph-soft': '14px' };
    const tiny = host(120, 80);
    mountSeason({ host: tiny.el, canvas: tiny.canvas, id: 'pf-spring-3', still: true })();
    expect(calls[1]!.lay).toBeUndefined();
  });
});
