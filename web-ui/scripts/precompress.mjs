// Post-build step: writes name.br (brotli q11) and name.gz (gzip 9) next to every compressible file in dist, for the Go server
// (backend/internal/webui) to serve as-is. Zero dependencies (node:zlib). Usage: node scripts/precompress.mjs [dist]
import { readdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { join, extname } from 'node:path';

// Text-like formats only; images, woff2 and opus are already compressed.
export const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.webmanifest', '.wasm', '.txt', '.xml', '.map']);

export function precompress(dist) {
  const stats = { files: 0, raw: 0, br: 0, gz: 0 };
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && COMPRESSIBLE.has(extname(e.name).toLowerCase())) one(p);
    }
  };
  const one = (p) => {
    // stale copies from an earlier run must never outlive a changed source
    rmSync(`${p}.br`, { force: true });
    rmSync(`${p}.gz`, { force: true });
    const src = readFileSync(p);
    if (src.length < 64) return;
    const br = brotliCompressSync(src, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: src.length, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC },
    });
    const gz = gzipSync(src, { level: 9 });
    stats.files++;
    stats.raw += src.length;
    if (br.length < src.length) { writeFileSync(`${p}.br`, br); stats.br += br.length; } else stats.br += src.length;
    if (gz.length < src.length) { writeFileSync(`${p}.gz`, gz); stats.gz += gz.length; } else stats.gz += src.length;
  };
  walk(dist);
  return stats;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dist = process.argv[2] ?? 'dist';
  statSync(join(dist, 'index.html')); // fail loudly when the build did not run
  const s = precompress(dist);
  const kb = (n) => (n / 1024).toFixed(1);
  console.log(`precompress: ${s.files} files, ${kb(s.raw)} KB raw -> ${kb(s.gz)} KB gzip, ${kb(s.br)} KB brotli`);
}
