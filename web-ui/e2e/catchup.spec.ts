import { expect, newUser, test } from './fixtures';
import { watchText } from './observe';
import { makePeer, until } from './peer';

/**
 * Long history catch-up: N messages are sent while the reader is offline. After reconnecting the chat must arrive complete and in order,
 * the "Catching up" strip must show, the decrypt worker must be served under the real CSP (no violation), and the main thread's long tasks are
 * reported. `E2E_CATCHUP_INLINE=1` switches the decrypt backend to inline (the "before" numbers); `E2E_CATCHUP_N` sets the size.
 */
test('catch-up of a long offline history: complete, in order, strip shown, worker under CSP, long tasks measured', async ({ browser, stack }, info) => {
  test.setTimeout(900_000);
  test.skip(info.project.name !== 'chromium');
  const N = Number(process.env.E2E_CATCHUP_N ?? 1500);
  const inline = process.env.E2E_CATCHUP_INLINE === '1';
  const peer = await makePeer(stack.url);
  await peer.engine.onboard({ setupToken: stack.setupToken, displayName: 'Seeder' });
  await peer.engine.start();
  const chatId = await peer.engine.createChat('direct');
  const inv = await peer.engine.createInvite(chatId);
  const b = await newUser(browser, stack, 'Reader');
  const csp: string[] = [];
  b.page.on('console', (m) => {
    if (m.text().includes('CSPVIOLATION') || /Content Security Policy|Trusted Type/i.test(m.text())) csp.push(m.text());
  });
  const workerUrls: string[] = [];
  b.page.on('worker', (w) => workerUrls.push(w.url()));
  if (inline) await b.ctx.addInitScript(() => localStorage.setItem('chat.decrypt', 'inline'));
  await b.page.goto(`/j#${inv.code}`);
  await b.page.getByLabel('Your name').fill('Reader');
  await b.page.getByRole('button', { name: 'Start' }).click();
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await until('peer sees reader', () => !peer.engine.getChat(chatId)?.waitingForJoin);
  await b.page.goto('/');

  b.net.off();
  await b.ctx.setOffline(true);
  for (let i = 1; i <= N; i++) await peer.engine.sendText(chatId, `message ${i} ${'lorem ipsum '.repeat(i % 5)}`);
  await until('outbox flushed', async () => (await peer.engine.loadLatest(chatId, 1)).messages.every((m) => m.seq !== null), 600_000);

  const cdp = await b.ctx.newCDPSession(b.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await b.page.evaluate(() => {
    const w = window as unknown as { __lt: { start: number; dur: number }[] };
    w.__lt = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__lt.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: false });
  });
  const strip = await watchText(b.page, '.netbar.catchup', 'Catching up…');
  const t0 = Date.now();
  b.net.on();
  await b.ctx.setOffline(false);
  await b.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(b.page.locator('.rows .row-preview', { hasText: new RegExp(`^message ${N} `) })).toBeVisible({ timeout: 600_000 });
  const ms = Date.now() - t0;
  const lt = await b.page.evaluate(() => (window as unknown as { __lt: { dur: number }[] }).__lt.map((x) => x.dur));
  const stats = { backend: inline ? 'inline' : 'worker', messages: N, ms, longTasks: lt.length, longTaskTotalMs: Math.round(lt.reduce((s, x) => s + x, 0)), longTaskMaxMs: Math.round(Math.max(0, ...lt)), stripShown: await strip() };
  console.log(`CATCHUP ${JSON.stringify(stats)}`);
  info.annotations.push({ type: 'catchup', description: JSON.stringify(stats) });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  expect(stats.stripShown).toBeGreaterThanOrEqual(1);
  expect(csp).toEqual([]);
  if (!inline) expect(workerUrls.some((u) => /\/assets\/decrypt\.worker-[\w-]+\.js$/.test(u))).toBe(true);
  else expect(workerUrls.some((u) => /decrypt\.worker/.test(u))).toBe(false);

  // complete and in order: walk the chat top to bottom and collect what is rendered
  await b.page.locator('.rows a.row').first().click();
  const seen: number[] = [];
  const grab = async () => {
    const texts = await b.page.locator('.msg .text').allTextContents();
    for (const t of texts) {
      const n = Number(/^message (\d+) /.exec(t)?.[1]);
      if (n && seen[seen.length - 1] !== n && !seen.includes(n)) seen.push(n);
    }
  };
  const vl = b.page.locator('.vl').first();
  for (let guard = 0; guard < 400; guard++) {
    await vl.evaluate((el) => (el.scrollTop = 0));
    await b.page.waitForTimeout(80);
    if ((await b.page.locator('.msg .text', { hasText: /^message 1 / }).count()) > 0) break;
  }
  await b.page.waitForTimeout(300);
  for (let guard = 0; guard < 4000; guard++) {
    await grab();
    const atEnd = await vl.evaluate((el) => {
      el.scrollTop += el.clientHeight * 0.6;
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    });
    await b.page.waitForTimeout(20);
    if (atEnd) {
      await grab();
      break;
    }
  }
  expect(seen).toEqual(Array.from({ length: N }, (_, i) => i + 1));
  await peer.stop();
});
