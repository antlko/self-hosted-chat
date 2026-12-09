import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appBuildId } from './buildPlugin';

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'appbuild-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

describe('appBuildId', () => {
  const base = { 'index.html': '<html>', 'src/a.ts': 'a', 'public/icon.svg': '<svg/>', 'package.json': '{}', 'package-lock.json': '{"v":1}', 'vite.config.ts': 'export default {}' };
  it('is stable for the same sources, 16 hex long', () => {
    expect(appBuildId(tree(base))).toBe(appBuildId(tree(base)));
    expect(appBuildId(tree(base))).toMatch(/^[0-9a-f]{16}$/);
  });
  it('changes with source, public files and index.html; ignores tests', () => {
    const id = appBuildId(tree(base));
    expect(appBuildId(tree({ ...base, 'src/a.ts': 'b' }))).not.toBe(id);
    expect(appBuildId(tree({ ...base, 'public/icon.svg': '<svg x/>' }))).not.toBe(id);
    expect(appBuildId(tree({ ...base, 'index.html': '<html >' }))).not.toBe(id);
    expect(appBuildId(tree({ ...base, 'src/a.test.ts': 'x' }))).toBe(id);
  });
  it('covers dependencies and build config (a dependency-only deploy is a new build)', () => {
    const id = appBuildId(tree(base));
    expect(appBuildId(tree({ ...base, 'package-lock.json': '{"v":2}' }))).not.toBe(id);
    expect(appBuildId(tree({ ...base, 'package.json': '{"a":1}' }))).not.toBe(id);
    expect(appBuildId(tree({ ...base, 'vite.config.ts': 'export default {a:1}' }))).not.toBe(id);
  });
  it('ignores OS junk files, so two machines give the same id', () => {
    const id = appBuildId(tree(base));
    expect(appBuildId(tree({ ...base, 'src/.DS_Store': 'x', 'public/.DS_Store': 'y', 'src/Thumbs.db': 'z', 'src/._a.ts': 'q', 'src/a.ts~': 'w' }))).toBe(id);
  });
});
