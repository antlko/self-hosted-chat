import { expect, pair, send, test } from './fixtures';

/**
 * Regression: a message menu opened while the list "glides" (a row grew, the list re-pinned to the bottom and the rows animate with a
 * transform) was closed by the scroll events the browser fires while the transform's extra scrollable overflow shrinks back
 * (the menu closes on any scroll outside it). The list must not gain scrollable overflow from that animation.
 */
test('list glide: the transform animation of the rows never makes the list scrollable beyond its settled height', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  await send(a, 'glide me');
  await expect(b.page.locator('.msg .text', { hasText: 'glide me' })).toBeVisible();
  await expect(b.page.locator('.msg', { hasText: 'glide me' }).locator('.bubble.can-act')).toHaveCount(1, { timeout: 30_000 });
  await expect(a.page.locator('.msg', { hasText: 'glide me' }).locator('.bubble.can-act')).toHaveCount(1, { timeout: 30_000 });
  await b.page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.vl')!;
    const w = window as unknown as { __maxOverflow: number; __scrolls: number };
    w.__maxOverflow = 0;
    w.__scrolls = 0;
    el.addEventListener('scroll', () => (w.__scrolls += 1));
    const tick = () => {
      w.__maxOverflow = Math.max(w.__maxOverflow, el.scrollHeight - el.clientHeight);
      requestAnimationFrame(tick);
    };
    tick();
  });
  // the chip makes B's last row taller: the list re-pins and glides
  await a.page.locator('.msg', { hasText: 'glide me' }).locator('.bubble').hover();
  await a.page.locator('.msg', { hasText: 'glide me' }).locator('.rx-heart').click();
  await expect(b.page.locator('.msg', { hasText: 'glide me' }).locator('.rx-chip')).toHaveCount(1);
  await expect(b.page.locator('.vl-row').first()).toBeVisible();
  await b.page.waitForTimeout(600); // the glide is 200 ms: a fixed wait is the point (nothing to poll for)
  const r = await b.page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.vl')!;
    const w = window as unknown as { __maxOverflow: number };
    return { max: w.__maxOverflow, settled: el.scrollHeight - el.clientHeight };
  });
  expect(r.max).toBeLessThanOrEqual(r.settled);
});
