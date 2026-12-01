import { expect, newUser, test } from './fixtures';
import { makePeer, until } from './peer';

/**
 * Prepending an older page while the user sits at the very top (scrollTop 0, where browsers do not anchor) or near it must not move the rows
 * the user is looking at: the same row keeps its on-screen y (a few px; a jump is hundreds). Seeded by a headless engine peer (a real history, real page loads).
 */
test('older pages are prepended without moving the visible rows (at scrollTop 0 and below it)', async ({ browser, stack }, info) => {
  // WebKit loads the pages faster than the top row can be sampled (it passed when sampled, but the sampling is a race there): Chromium only
  test.skip(info.project.name !== 'chromium');
  test.setTimeout(240_000);
  const N = 400;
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
  for (let i = 1; i <= N; i++) await peer.engine.sendText(chatId, `message ${i} ${'lorem ipsum '.repeat(i % 6)}`);
  await until('outbox flushed', async () => (await peer.engine.loadLatest(chatId, 1)).messages.every((m) => m.seq !== null), 120_000);
  await expect(b.page.locator('.msg .text', { hasText: new RegExp(`^message ${N} `) })).toBeVisible({ timeout: 60_000 });

  // a fresh load of the chat: the latest 50 rows, everything older arrives page by page while scrolling up
  await b.page.goto('/');
  await b.page.getByRole('link', { name: /Seeder/ }).first().click();
  // (the chat opens at the first unread message, in the middle of the loaded window)
  await expect(b.page.locator('.msg').first()).toBeVisible({ timeout: 60_000 });

  const r = await b.page.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('.vl')!;
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    const firstRow = () => {
      const top = el.getBoundingClientRect().top;
      return [...el.querySelectorAll<HTMLElement>('.msg[data-cmid]')].find((m) => m.getBoundingClientRect().top >= top);
    };
    await sleep(1500); // let the first layout settle (the chat opens at the first unread message)
    const deltas: number[] = [];
    const rounds: { st: number; grew: boolean; moved: number | null }[] = [];
    let pages = 0;
    let atZero = 0;
    // Jump straight to the top (the chat opened in the middle of its loaded window): the row at the top is sampled as soon as it is rendered, then the
    // scroll is never touched until the next older page has arrived. Browsers do not anchor at scrollTop 0: the row must still stay where it was.
    const frame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
    for (let round = 0; round < 30 && pages < 4; round++) {
      const h0 = el.scrollHeight;
      el.scrollTop = 0;
      // Track the row at the top on EVERY frame; the page arrives asynchronously, so the last sample before the scroll height grows is the position
      // the user was looking at (no race between "page arrived" and "row sampled").
      let last: { key: string; y: number; st: number } | null = null;
      let grew = false;
      for (let f = 0; f < 120 && !grew; f++) {
        await frame();
        if (el.scrollHeight > h0 + 40) {
          grew = true;
          break;
        }
        const row = firstRow();
        if (row?.dataset.cmid) last = { key: row.dataset.cmid, y: row.getBoundingClientRect().top, st: el.scrollTop };
      }
      if (!grew) continue;
      pages++;
      if (!last) {
        await sleep(600); // the page came in the very first frame: nothing was sampled before it
        continue;
      }
      if (last.st <= 1) atZero++;
      await sleep(600); // settled
      const after = el.querySelector<HTMLElement>(`.msg[data-cmid="${last.key}"]`);
      const moved = after ? Math.round(after.getBoundingClientRect().top - last.y) : null;
      rounds.push({ st: Math.round(last.st), grew, moved });
      deltas.push(moved ?? 9999); // 9999: the row we looked at left the DOM, the view jumped
    }
    return { rounds, pages, atZero, deltas, rows: document.querySelectorAll('.vl-row').length };
  });
  console.log(`SCROLL-ANCHOR ${JSON.stringify(r)}`);
  expect(r.pages).toBeGreaterThanOrEqual(2);
  expect(r.atZero).toBeGreaterThanOrEqual(1); // at least one page arrived while the list sat at scrollTop 0
  for (const d of r.deltas) expect(Math.abs(d)).toBeLessThanOrEqual(4); // a few px: the date header is re-measured; a jump is hundreds
  await peer.stop();
});
