// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper
import { BUDGET_KB, initialJsGzip } from '../../scripts/check-bundle.mjs';

const dist = join(import.meta.dirname, '..', '..', 'dist');
describe('media is lazy', () => {
  it.skipIf(!existsSync(join(dist, 'index.html')))('entry stays within budget and contains no media chunks code (needs a build)', () => {
    const r = initialJsGzip(dist) as { bytes: number; files: string[] };
    expect(r.bytes / 1024).toBeLessThanOrEqual(BUDGET_KB as number);
    for (const f of r.files) {
      const src = readFileSync(join(dist, f), 'utf8');
      for (const marker of ['media-preview', 'media-viewer', 'image.worker', 'GPS']) expect(src.includes(marker), `${marker} in ${f}`).toBe(false);
    }
  });
});
