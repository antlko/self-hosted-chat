// Search benchmark (--alt backfill [--flush-every 5000] = the real SearchService backfill path): node scripts/bench-search.mjs [--n 1000000] [--mode node|chromium] [--throttle 4] [--storage memory|idb] [--queries 300] [--batch 200] [--heap-mb 60]
// Bundles src/search/bench/entry.ts with vite and runs it in Node (memory storage) or headless Chromium (real IndexedDB + WebCrypto, optional CPU throttling).
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const n = Number(arg('n', '1000000'));
const mode = arg('mode', 'chromium');
const throttle = Number(arg('throttle', '1'));
const storage = arg('storage', mode === 'node' ? 'memory' : 'idb');
const queries = Number(arg('queries', '300'));
const batch = Number(arg('batch', '200'));
const alt = arg('alt', '');
const flushEvery = Number(arg('flush-every', '5000'));
const heapMb = Number(arg('heap-mb', '60'));
const root = resolve(import.meta.dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'bench-search-'));
const entry = resolve(root, 'src/search/bench/entry.ts');

await build({
  root,
  logLevel: 'error',
  configFile: false,
  build: { lib: { entry, formats: ['es'], fileName: 'bench' }, outDir: out, minify: false, target: 'es2022', emptyOutDir: true },
});
const file = join(out, 'bench.js');
const opts = { n, chats: 200, storage, batch, queries, maxHeapBytes: heapMb * 1024 * 1024 };
console.log(`bench-search: n=${n} mode=${mode} storage=${storage} throttle=${throttle}x batch=${batch} heap budget=${heapMb}MB`);
let result;
try {
  if (mode === 'node') {
    const m = await import(pathToFileURL(file).href);
    const t = (global.gc ? global.gc : undefined);
    result = await m.runBench({ ...opts, log: console.log, heap: () => process.memoryUsage().heapUsed, gc: t });
  } else {
    const { chromium } = await import('@playwright/test');
    const server = createServer((req, res) => {
      if (req.url === '/bench.js') {
        res.setHeader('content-type', 'text/javascript');
        res.end(readFileSync(file));
      } else {
        res.setHeader('content-type', 'text/html');
        res.end('<!doctype html><title>bench</title><script type="module">import * as m from "/bench.js"; window.m = m;</script>');
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = await chromium.launch({ args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'] });
    const page = await (await browser.newContext()).newPage();
    page.on('console', (m) => console.log(m.text()));
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction('window.m');
    if (throttle > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
    if (alt === 'backfill') {
      result = await page.evaluate(async (o) => window.m.runBackfillBench({ ...o, log: (s) => console.log(s), heap: () => performance.memory?.usedJSHeapSize, gc: () => window.gc?.() }), { n, chats: 200, flushEveryDocs: flushEvery, pageSize: 100 });
    } else if (alt) {
      result = await page.evaluate(async ({ alt, n }) => {
        const log = (s) => console.log(s);
        if (alt === 'hmac') return [await window.m.hmacBuckets(n, 6, log), await window.m.hmacBuckets(n, 3, log)];
        return await window.m.inMemory(n, log, () => performance.memory?.usedJSHeapSize, () => window.gc?.());
      }, { alt, n });
    } else
    result = await page.evaluate(async (o) => {
      return await window.m.runBench({ ...o, log: (s) => console.log(s), heap: () => performance.memory?.usedJSHeapSize, gc: () => window.gc?.() });
    }, opts);
    await browser.close();
    server.close();
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log('RESULT ' + JSON.stringify(result));
