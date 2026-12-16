/**
 * The seasonal profile backgrounds (ADR-016): autumn, winter, spring, summer x three variations (`pf-<season>-<n>`; the bare `pf-<season>` is variation 1),
 * each drawn for the light or the dark theme kind: 24 looks. PURE: no DOM, no timers; every position is a closed-form function of the time `t` and a seeded
 * constant, so the same (id, size, kind, seed) always draws the same frame, any frame can be drawn on its own (the still frame at t = STILL_T is just
 * `draw(ctx, 3)`), and a pause/resume never jumps. The sky is CSS (profilebg.css, paints before this chunk loads); a scene draws only what stands in front of
 * it. Everything static (hills, trees, houses...) is painted ONCE into a sprite and blitted with one drawImage; moving things are small pre-rendered sprites
 * so a frame is <= MAX_PRIMS cheap blits, no per-frame gradients or paths. The pieces live in kit.ts and one file per season.
 */
import { seasonOf } from '../../../engine/profilebg';
import { autumn1, autumn2, autumn3 } from './autumn';
import { defaultLay, mulberry32, type Build, type Lay, type MkSprite, type Scene } from './kit';
import { spring1, spring2, spring3 } from './spring';
import { summer1, summer2, summer3 } from './summer';
import { winter1, winter2, winter3 } from './winter';

export { MAX_PRIMS, STILL_T, flashAt, hash01, mulberry32, seedOf } from './kit';
export type { Lay, MkSprite, Scene, Sprite } from './kit';

const BUILDERS: Record<string, readonly [Build, Build, Build]> = {
  autumn: [autumn1, autumn2, autumn3],
  winter: [winter1, winter2, winter3],
  spring: [spring1, spring2, spring3],
  summer: [summer1, summer2, summer3],
};

/** Builds the scene of `pf-<season>[-<n>]` for a canvas of w x h pixels in the light or dark kind; `lay` = the ground strip (default: the lower 30 %). Unknown id => null. */
export function createScene(id: string, w: number, h: number, dark: boolean, seed: number, mk: MkSprite, lay?: Lay): Scene | null {
  const s = seasonOf(id);
  if (!s) return null;
  return BUILDERS[s.season][s.n - 1](w, h, dark, mulberry32(seed), mk, seed, lay ?? defaultLay(h));
}
