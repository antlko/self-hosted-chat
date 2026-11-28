// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Backstop for the eslint rule (no-restricted-syntax): `.internals` may appear only in the engine, and in tests. */

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}

describe('engine.internals is not used by features', () => {
  it('only engine/, and tests reference .internals', () => {
    const root = process.cwd();
    const bad = walk(join(root, 'src'))
      .map((f) => relative(root, f))
      .filter((f) => !f.startsWith('src/engine/') && !/\.test\.tsx?$/.test(f) && !f.endsWith('.test-util.ts'))
      .filter((f) => /\.internals\b/.test(readFileSync(join(root, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});
