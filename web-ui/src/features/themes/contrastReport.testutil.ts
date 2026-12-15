import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrast } from '../colors/palette';
import { over } from './palettes';

/** Colour variables of styles/base.css (hex values only) for the original light and dark themes: read from the real file, never copied. */
export function baseTheme(kind: 'light' | 'dark'): Record<string, string> {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/base.css'), 'utf8');
  const a = css.indexOf(':root {');
  const b = css.indexOf(":root[data-theme='dark'] {");
  const c = css.indexOf('@media (prefers-color-scheme: dark)');
  const block = kind === 'light' ? css.slice(a, b) : css.slice(b, c);
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)) out[m[1]!] = m[2]!;
  if (kind === 'dark') for (const [k, v] of Object.entries(baseTheme('light'))) out[k] ??= v;
  return out;
}

export interface Pair {
  name: string;
  fg: string;
  bg: string;
  min: number;
  ratio: number;
}

/** Every text-like pair of a theme with its target (WCAG AA for normal text 4.5; ticks / icons 3). Colours are #rrggbb or a var map. */
export function pairs(v: Record<string, string>): Pair[] {
  const out: Pair[] = [];
  const add = (name: string, fg: string | undefined, bg: string | undefined, min: number): void => {
    if (!fg || !bg) return;
    out.push({ name, fg, bg, min, ratio: contrast(fg, bg) });
  };
  const g = (k: string): string => v[k]!;
  const surfaces = ['--bg', '--panel', '--chat-bg', '--input-bg', '--surface-2', '--bubble-in', '--bubble-out'];
  for (const s of surfaces) {
    add(`text on ${s}`, g('--text'), g(s), 4.5);
    add(`text-2 on ${s}`, g('--text-2'), g(s), 4.5);
  }
  for (const s of ['--bg', '--panel', '--surface-2', '--bubble-in', '--bubble-out']) {
    add(`accent on ${s}`, g('--accent'), g(s), 4.5);
    add(`link on ${s}`, g('--link') ?? g('--accent'), g(s), 4.5);
    add(`danger on ${s}`, g('--danger'), g(s), 4.5);
  }
  add('ok on --panel', g('--ok'), g('--panel'), 4.5);
  add('accent-fg on accent', g('--accent-fg'), g('--accent'), 4.5);
  add('sel-fg on sel', g('--sel-fg'), g('--sel'), 4.5);
  add('bubble-text on bubble-in', g('--bubble-text'), g('--bubble-in'), 4.5);
  add('bubble-text on bubble-out', g('--bubble-text'), g('--bubble-out'), 4.5);
  add('text on warn-bg', g('--text'), g('--warn-bg'), 4.5);
  add('tick on --bubble-in', g('--tick'), g('--bubble-in'), 3);
  add('tick on --bubble-out', g('--tick'), g('--bubble-out'), 3);
  // text selected over the panel / chat background: --selection is translucent, so measure the composite
  const sel = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(v['--selection'] ?? '');
  if (sel) {
    const top = `#${[sel[1], sel[2], sel[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`;
    for (const s of ['--panel', '--chat-bg']) add(`text on selection over ${s}`, g('--text'), over(top, Number(sel[4]), g(s)), 4.5);
  }
  return out;
}
