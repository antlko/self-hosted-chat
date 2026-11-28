// node spike/run.mjs : builds the spike, serves it with vite preview, measures both implementations on 4x throttled Chromium.
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const root = new URL('..', import.meta.url).pathname;
const run = (args) => new Promise((res, rej) => spawn('npx', args, { cwd: root, stdio: 'inherit' }).on('exit', (c) => (c ? rej(new Error(String(c))) : res())));
await run(['vite', 'build', '--config', 'spike/vite.config.ts']);
const srv = spawn('npx', ['vite', 'preview', '--config', 'spike/vite.config.ts', '--port', '4177', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const b = await chromium.launch();
for (const impl of ['mine', 'virtua']) {
  const ctx = await b.newContext({ viewport: { width: 420, height: 800 } });
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:4177/index.html?impl=${impl}`);
  await p.waitForSelector('.row');
  await p.waitForTimeout(500);
  const t0 = Date.now();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const stats = await p.evaluate(async () => {
    const el = [...document.querySelectorAll('div')].find((d) => getComputedStyle(d).overflowY === 'auto' || getComputedStyle(d).overflowY === 'scroll');
    const frames = [];
    let last = performance.now(), run = true;
    const tick = (t) => { frames.push(t - last); last = t; if (run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    for (let i = 0; i < 240; i++) { el.scrollTop -= 700; await new Promise((r) => requestAnimationFrame(() => r())); }
    for (let i = 0; i < 240; i++) { el.scrollTop += 700; await new Promise((r) => requestAnimationFrame(() => r())); }
    run = false;
    const s = frames.slice(2).sort((a, b) => a - b);
    const pct = (q) => s[Math.min(s.length - 1, Math.floor(s.length * q))];
    return { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: s[s.length - 1], rows: document.querySelectorAll('.row').length };
  });
  // prepend anchoring: scroll to the middle, remember the first visible row, prepend 40, compare its screen position
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const anchor = await p.evaluate(async () => {
    const el = [...document.querySelectorAll('div')].find((d) => getComputedStyle(d).overflowY === 'auto' || getComputedStyle(d).overflowY === 'scroll');
    el.scrollTop = 0; await new Promise((r) => setTimeout(r, 200));
    el.scrollTop = el.scrollHeight / 2; await new Promise((r) => setTimeout(r, 300));
    const rows = [...document.querySelectorAll('.row')];
    const probe = rows.find((r) => r.getBoundingClientRect().top > 100);
    const before = probe.getBoundingClientRect().top; const id = probe.textContent;
    window.prepend(); await new Promise((r) => setTimeout(r, 500));
    const after = [...document.querySelectorAll('.row')].find((r) => r.textContent === id)?.getBoundingClientRect().top;
    return { drift: after === undefined ? 'row-gone' : Math.round((after - before) * 10) / 10 };
  });
  console.log(impl, JSON.stringify({ ...stats, ...anchor }), `(${Date.now() - t0} ms)`);
  await ctx.close();
}
await b.close();
srv.kill();
