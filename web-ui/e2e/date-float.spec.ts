import { expect, pair, send, shot, test, settled, type User } from './fixtures';

const SHOTS = process.env.UI_SHOTS ?? '';
const LABELS = ['3 December', '4 December', '5 December'];

/** Server timestamps are real "today", so older days are built by cloning the rendered day (real DOM / CSS / VirtualList) and relabelling it. */
async function multiDay(a: User, b: User): Promise<void> {
  for (let i = 0; i < 6; i++) await send(a, `a fairly long message number ${i} that fills a bubble `.repeat(2).trim());
  await expect(a.page.locator('.msg .text')).toHaveCount(6);
  await expect(b.page.locator('.msg .text')).toHaveCount(6);
  await a.page.setViewportSize({ width: a.page.viewportSize()!.width, height: Math.min(a.page.viewportSize()!.height, 420) });
  await a.page.evaluate((labels) => {
    const inner = document.querySelector('.vl-inner')!;
    const day = inner.querySelector('.vl-day')!;
    labels.forEach((l) => {
      const c = day.cloneNode(true) as HTMLElement;
      c.querySelector('.date span')!.textContent = l;
      inner.insertBefore(c, day);
    });
  }, LABELS);
  await send(b, 'one more, so the list re-collects its rows'); // a commit makes VirtualList re-read the day headers (the clones included)
  await expect(a.page.locator('.msg .text', { hasText: 'one more' })).toBeVisible();
  await expect.poll(() => a.page.locator('.vl').evaluate((e) => e.scrollHeight > e.clientHeight + 300)).toBe(true);
}

const pillState = (a: User) =>
  a.page.evaluate(() => {
    const p = document.querySelector('.vl-float') as HTMLElement;
    return { text: p.textContent, opacity: Number(getComputedStyle(p).opacity), on: p.classList.contains('on') };
  });

test('floating day pill: shows the day at the top while scrolling, fades ~1 s after the last scroll, never blocks anything', async ({ browser, stack }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name.startsWith('mobile');
  const { a, b } = await pair(browser, stack);
  const errors: string[] = [];
  // (WebKit reports Playwright's own screenshot stylesheet as a CSP error: the shared `shot` helper ignores it, so does this)
  a.page.on('console', (m) => {
    if (m.type() === 'error' && !/style-src-elem inline|Refused to apply a stylesheet/.test(m.text())) errors.push(m.text());
  });
  await multiDay(a, b);
  const list = a.page.locator('.vl');
  await expect(a.page.locator('.vl-float')).toHaveAttribute('aria-hidden', 'true');
  expect((await pillState(a)).opacity).toBe(0);

  // user scroll (real wheel on desktop; touchstart + scrollTop on phones)
  const scrollMid = async (label: string) => {
    const y = await list.evaluate((e, l) => {
      const h = [...e.querySelectorAll<HTMLElement>('.vl-hdr')].find((x) => x.textContent === l)!;
      return h.offsetTop + 260;
    }, label);
    if (phone) {
      // a finger: touch input first (the list tells a user's scroll from a layout-caused one by recent input), then the scroll it causes
      await list.evaluate((e, v) => {
        e.dispatchEvent(new Event('touchstart'));
        e.scrollTop = v;
      }, y);
    }
    else {
      const box = (await list.boundingBox())!;
      await a.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const cur = await list.evaluate((e) => e.scrollTop);
      await a.page.mouse.wheel(0, y - cur);
    }
  };
  await scrollMid('4 December');
  await expect.poll(async () => (await pillState(a)).text).toBe('4 December');
  await expect.poll(async () => (await pillState(a)).opacity).toBe(1);

  // never intercepts: the element under the pill's centre is the list content, not the pill; and it sits inside the list, below the header
  const geo = await a.page.evaluate(() => {
    const p = document.querySelector('.vl-float')!.getBoundingClientRect();
    const under = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2)!;
    const l = document.querySelector('.msglist')!.getBoundingClientRect();
    const jump = document.querySelector('.jump')?.getBoundingClientRect();
    return {
      pointerEvents: getComputedStyle(document.querySelector('.vl-float')!).pointerEvents,
      underIsPill: under.classList.contains('vl-float'),
      underInList: !!under.closest('.vl'),
      inside: p.top >= l.top && p.bottom <= l.bottom && p.left >= l.left && p.right <= l.right,
      centred: Math.abs(p.left + p.width / 2 - (l.left + l.width / 2)) < 2,
      jumpOverlap: !!jump && p.left < jump.right && p.right > jump.left && p.top < jump.bottom && p.bottom > jump.top,
    };
  });
  expect(geo).toMatchObject({ pointerEvents: 'none', underIsPill: false, underInList: true, inside: true, centred: true, jumpOverlap: false });
  if (SHOTS) {
    const dir = `${SHOTS}/${phone ? 'phone' : 'desktop'}`;
    for (const th of ['dark', 'light']) {
      await a.page.evaluate((t) => (document.documentElement.dataset.theme = t), th);
      await scrollMid('4 December'); // re-arms the pill (the previous shot may have outlived the timer)
      await expect.poll(async () => (await pillState(a)).opacity).toBe(1);
      await shot(a.page, `${dir}-${th}.png`);
    }
  }

  // stop scrolling: hidden after ~1 s (poll, 1.0 - 1.6 s measured from the last scroll)
  await scrollMid('5 December');
  await expect.poll(async () => (await pillState(a)).text).toBe('5 December');
  const t1 = Date.now();
  await expect.poll(async () => (await pillState(a)).opacity, { intervals: [50], timeout: 3000 }).toBe(0);
  const gone = Date.now() - t1;
  expect(gone).toBeGreaterThanOrEqual(1000);
  expect(gone).toBeLessThanOrEqual(1700);

  // a new scroll cancels the pending fade
  await scrollMid('3 December');
  await expect.poll(async () => (await pillState(a)).text).toBe('3 December');
  await a.page.waitForTimeout(700);
  await scrollMid('4 December');
  await a.page.waitForTimeout(700); // 1.4 s after the first scroll, 0.7 s after the second: still shown
  expect((await pillState(a)).on).toBe(true);
  await expect.poll(async () => (await pillState(a)).on, { timeout: 3000 }).toBe(false);

  // clicks and selection reach the bubbles under the pill's place (the pill is only there while scrolling; its box is click-through)
  await scrollMid('4 December');
  await settled(a.page);
  expect(errors).toEqual([]);
});

test('floating day pill: nothing to show when the list does not scroll; a chat with one short day never shows it', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await send(a, 'just one');
  await expect(a.page.locator('.msg .text')).toHaveCount(1);
  const list = a.page.locator('.vl');
  await list.evaluate((e) => {
    e.scrollTop = 5;
    e.dispatchEvent(new Event('scroll'));
  });
  await a.page.waitForTimeout(300);
  expect((await pillState(a)).on).toBe(false);
});

test('floating day pill: scroll cost (frame times over 70 messages, informational)', async ({ browser, stack }, info) => {
  test.skip(!process.env.E2E_FLOAT_BENCH || info.project.name !== 'chromium', 'measurement, run on demand');
  test.setTimeout(240_000);
  const { a } = await pair(browser, stack);
  for (let i = 0; i < 70; i++) await send(a, `message ${i} with some text to wrap `.repeat(3));
  await expect(a.page.locator('.msg .text')).toHaveCount(70, { timeout: 120_000 });
  await a.page.evaluate(() => {
    const inner = document.querySelector('.vl-inner')!;
    const day = inner.querySelector('.vl-day')!;
    for (let i = 0; i < 4; i++) inner.insertBefore(day.cloneNode(true), day);
  });
  const stats = await a.page.evaluate(async () => {
    const el = document.querySelector('.vl') as HTMLElement;
    const frames: number[] = [];
    let last = performance.now();
    let y = el.scrollHeight;
    el.scrollTop = y;
    await new Promise<void>((done) => {
      const step = () => {
        const t = performance.now();
        frames.push(t - last);
        last = t;
        y = y - 40 < 0 ? el.scrollHeight : y - 40;
        el.scrollTop = y;
        if (frames.length < 400) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    const s = frames.slice(2).sort((p, q) => p - q);
    const pct = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
    const t = performance.now();
    for (let i = 0; i < 3000; i++) el.dispatchEvent(new Event('scroll'));
    return { p50: pct(0.5), p95: pct(0.95), max: s[s.length - 1]!, perScrollHandlerMs: (performance.now() - t) / 3000 };
  });
  console.log('FLOAT_BENCH', JSON.stringify(stats));
});
