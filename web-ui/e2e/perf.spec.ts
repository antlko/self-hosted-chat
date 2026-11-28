import { expect, newUser, test } from './fixtures';
import { makePeer, until } from './peer';

/** 10k messages seeded by a headless engine peer; the browser (4x CPU throttle) scrolls the list and frame times are measured. */
test('9. 10k-message chat scroll smoke on 4x throttled Chromium', async ({ browser, stack }, info) => {
  test.setTimeout(1_200_000);
  test.skip(info.project.name !== 'chromium');
  const N = Number(process.env.E2E_PERF_N ?? 10_000);
  const peer = await makePeer(stack.url);
  await peer.engine.onboard({ setupToken: stack.setupToken, displayName: 'Seeder' });
  await peer.engine.start();
  const chatId = await peer.engine.createChat('direct');
  const inv = await peer.engine.createInvite(chatId);
  const b = await newUser(browser, stack, 'Reader');
  await b.page.goto(`/j#${inv.code}`);
  await b.page.getByLabel('Your name').fill('Reader');
  await b.page.getByRole('button', { name: 'Start' }).click();
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await until('peer sees reader', () => !peer.engine.getChat(chatId)?.waitingForJoin);
  for (let i = 1; i <= N; i++) {
    await peer.engine.sendText(chatId, `message ${i} ${'lorem ipsum '.repeat(i % 7)}`);
  }
  await until('outbox flushed', async () => (await peer.engine.loadLatest(chatId, 1)).messages.every((m) => m.seq !== null), 900_000);
  await expect(b.page.locator('.msg .text', { hasText: new RegExp(`^message ${N} `) })).toBeVisible({ timeout: 300_000 });

  const cdp = await b.ctx.newCDPSession(b.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const stats = await b.page.evaluate(async () => {
    const el = document.querySelector('.vl') as HTMLElement;
    const frames: number[] = [];
    let last = performance.now();
    let run = true;
    const tick = (t: number) => {
      frames.push(t - last);
      last = t;
      if (run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // fling up through the history, then back down
    for (let i = 0; i < 240; i++) {
      el.scrollTop -= 700;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    for (let i = 0; i < 240; i++) {
      el.scrollTop += 700;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    run = false;
    const s = frames.slice(2).sort((x, y) => x - y);
    const pct = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
    return { frames: s.length, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: s[s.length - 1]!, rows: document.querySelectorAll('.vl-row').length };
  });
  console.log(`PERF ${JSON.stringify({ messages: N, ...stats })}`);
  info.annotations.push({ type: 'perf', description: JSON.stringify(stats) });
  expect(stats.rows).toBeLessThan(150);
  expect(stats.p95).toBeLessThan(60);
  await peer.stop();
});
