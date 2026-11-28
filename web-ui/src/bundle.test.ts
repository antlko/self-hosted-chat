// @vitest-environment node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper
import { BUDGET_KB, initialJsGzip } from '../scripts/check-bundle.mjs';

const dist = join(import.meta.dirname, '..', 'dist');
describe('bundle budget', () => {
  it.skipIf(!existsSync(join(dist, 'index.html')))(`initial JS <= ${BUDGET_KB} KB gzip (needs a build)`, () => {
    const r = initialJsGzip(dist) as { bytes: number };
    expect(r.bytes / 1024).toBeLessThanOrEqual(BUDGET_KB as number);
  });
});
