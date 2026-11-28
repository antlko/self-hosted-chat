// Fails when the initial JS (entry chunk + its static imports) exceeds the gzip budget. Usage: node scripts/check-bundle.mjs [dist]
import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

export const BUDGET_KB = 110;
export function initialJsGzip(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const files = new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]));
  let total = 0;
  const walk = (f) => {
    const src = readFileSync(join(dist, f), 'utf8');
    total += gzipSync(src).length;
    for (const m of src.matchAll(/from"\.\/([^"]+\.js)"|import"\.\/([^"]+\.js)"/g)) {
      const dep = `assets/${m[1] ?? m[2]}`;
      if (!files.has(dep) && existsSync(join(dist, dep))) {
        files.add(dep);
        walk(dep);
      }
    }
  };
  for (const f of [...files]) walk(f);
  return { bytes: total, files: [...files] };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = initialJsGzip(process.argv[2] ?? 'dist');
  const kb = r.bytes / 1024;
  console.log(`initial JS: ${kb.toFixed(1)} KB gzip (budget ${BUDGET_KB} KB) in ${r.files.length} file(s)`);
  process.exit(kb <= BUDGET_KB ? 0 : 1);
}
