import type { Page } from '@playwright/test';
import { adminWithChats } from './chatsetup';
import { expect, test } from './fixtures';

/**
 * Buttons and input rows must never break a word ("Sav / e"), clip their text, leave the screen or sit off-centre next to their field: checked on the
 * main screens in en / ru / uk (long strings) at 320 px and at a wide desktop size.
 */
const audit = (p: Page) =>
  p.evaluate(() => {
    const out: string[] = [];
    const W = innerWidth;
    const vis = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[inert], [aria-hidden="true"]');
    };
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${(el.className?.toString() ?? '').split(' ').join('.')} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
    if (document.documentElement.scrollWidth > W + 1) out.push(`page overflows horizontally (${document.documentElement.scrollWidth} > ${W})`);
    const root = document.querySelector('.screen:not(.leaving)') ?? document.body; // the screen on top (the chat or list below it is not what the user looks at)
    for (const el of root.querySelectorAll('button, a.btn, [role="tab"]')) {
      if (!vis(el) || el.closest('.folder-tabs')) continue; // the tab row scrolls sideways on purpose
      const r = el.getBoundingClientRect();
      if (r.right > W + 1 || r.left < -1) out.push(`${label(el)}: outside the viewport (${Math.round(r.left)}..${Math.round(r.right)})`);
      if (el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('photo-btn')) out.push(`${label(el)}: text clipped (${el.scrollWidth} > ${el.clientWidth})`);
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent ?? '';
        for (const m of t.matchAll(/\S+/g)) {
          const tops = new Set<number>();
          for (let i = m.index!; i < m.index! + m[0].length; i++) {
            const rg = document.createRange();
            rg.setStart(n, i);
            rg.setEnd(n, i + 1);
            const b = rg.getBoundingClientRect();
            if (b.width > 0) tops.add(Math.round(b.top / 4));
          }
          if (tops.size > 1 && m[0].length > 1) out.push(`${label(el)}: the word "${m[0]}" is broken across lines`);
        }
      }
    }
    for (const f of document.querySelectorAll('.row-form')) {
      if (!vis(f)) continue;
      const kids = [...f.children].filter(vis).map((c) => c.getBoundingClientRect());
      const mid = kids.map((k) => k.top + k.height / 2);
      if (kids.length > 1 && Math.max(...mid) - Math.min(...mid) > 3) out.push(`${label(f)}: field and button are not centred on one line`);
      for (const b of f.querySelectorAll('.btn')) if (vis(b) && b.getBoundingClientRect().height > 60) out.push(`${label(b)}: wraps to several lines in a row with a field`);
    }
    return out;
  });

/** Screens slide in: wait until the geometry of every button is the same on three reads 120 ms apart. */
async function stable(p: Page): Promise<void> {
  const sig = () =>
    p.evaluate(() => {
      const root = document.querySelector('.screen:not(.leaving)');
      const r0 = root?.getBoundingClientRect();
      const inPlace = !root || (!!r0 && r0.left >= 0 && r0.right <= innerWidth + 1 && getComputedStyle(root).opacity === '1');
      return inPlace ? [...(root ?? document).querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}`; }).join(';') + '|' : `moving ${Math.random()}`;
    });
  let last = '';
  let same = 0;
  await expect
    .poll(async () => {
      const now = await sig();
      same = now === last ? same + 1 : 0;
      last = now;
      return same;
    }, { intervals: [120], timeout: 10_000 })
    .toBeGreaterThanOrEqual(2);
}

for (const lang of ['en', 'ru', 'uk'] as const) {
  test(`buttons and field rows are tidy in ${lang} at 320 px and wide`, async ({ browser, stack }) => {
    test.setTimeout(240_000);
    const a = await adminWithChats(browser, stack, ['Bob'], 'Team');
    const p = a.page;
    await p.evaluate((l) => localStorage.setItem('lang', l), lang);
    // two folders so that the folder screen has rows, a dirty rename (Save) and the picker
    await p.goto('/folders');
    for (const [i, n] of ['One', 'Two'].entries()) {
      await p.getByTestId('folder-create').click();
      await p.locator('.fl-create-form').locator('input').fill(n);
      await p.locator('.fl-create-form').locator('input').press('Enter');
      await expect(p.locator('.folder-item')).toHaveCount(i + 2); // + the built-in "All" row
    }
    const problems: string[] = [];
    const visit = async (what: string, go: () => Promise<unknown>, w: number) => {
      await p.setViewportSize({ width: w, height: 800 });
      await go();
      await stable(p);
      for (const x of await audit(p)) problems.push(`[${lang} ${w}px ${what}] ${x}`);
    };
    await p.goto('/');
    const team = (await p.locator('a.row').filter({ hasText: 'Team' }).first().getAttribute('data-chat'))!;
    for (const w of [320, 1280]) {
      await visit('folders', async () => {
        await p.goto('/folders');
        await stable(p); // typing into a field that is still sliding in would scroll the whole app sideways (Playwright scrolls it into view)
        await p.getByTestId('folder-create').click(); // the revealed name field with Cancel / Add
        await p.locator('.fl-create-form').locator('input').fill('A rather long folder name!!');
        await expect(p.locator('.fl-create-form .btn.primary')).toBeVisible();
      }, w);
      await visit('folder edit', async () => {
        await p.goto('/folders');
        await stable(p);
        await p.locator('.folder-item .fl-open').first().click();
        await p.locator('.fl-edit input[type="text"]').fill('A rather long folder name!!'); // dirty: Save appears
        await expect(p.locator('.fl-edit .btn.primary')).toBeVisible();
      }, w);
      await visit('folder picker', async () => {
        await p.getByRole('button', { name: /Choose chats|Выбрать чаты|Вибрати чати/ }).click();
        await expect(p.locator('.folder-picker')).toBeVisible();
      }, w);
      await visit('settings', () => p.goto('/settings'), w);
      await visit('new chat', () => p.goto('/new'), w);
      await visit('archive', () => p.goto('/archive'), w);
      await visit('list', () => p.goto('/'), w);
      await visit('drawer', async () => {
        await p.goto('/');
        await p.locator('.chatlist .bar .icon-btn').first().click();
        await expect(p.locator('.drawer')).toBeVisible();
      }, w);
      await visit('invite', () => p.goto(`/c/${encodeURIComponent(team)}/invite`), w);
      await visit('background', () => p.goto(`/c/${encodeURIComponent(team)}/background`), w);
      await visit('group info', async () => {
        await p.goto('/');
        await p.locator('a.row').filter({ hasText: 'Team' }).first().click();
        await p.locator('.who').click();
      }, w);
    }
    expect(problems).toEqual([]);
  });
}
