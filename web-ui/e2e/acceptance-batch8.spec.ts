import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { adminWithChats, pinFromMenu, row, rowTitles } from './chatsetup';
import { createInvite, expect, frames, joinViaLink, newUser, openSettingsFromMenu, pair, send, settled, setupAdmin, shot, test, type User } from './fixtures';
import type { Stack } from './stack';

/**
 * Independent acceptance audit of the owner's batch-8 checklist. Drives the real app, asserts what is objectively checkable, ALWAYS saves
 * screenshots (dark theme; 1280x800 and 375 wide) to $AUDIT_SHOTS (default: a folder in the OS temp dir). Observations go to the test output.
 */
const DIR = process.env.AUDIT_SHOTS ?? join(tmpdir(), 'audit-shots-batch8');
mkdirSync(DIR, { recursive: true });
const note = (s: string) => console.log(`[audit] ${s}`);
const snap = async (p: Page, name: string): Promise<void> => {
  await settled(p);
  await frames(p);
  await shot(p, `${DIR}/${name}.png`);
};
const VPS = { d: { width: 1280, height: 800 }, m: { width: 375, height: 740 } } as const;
type Vp = keyof typeof VPS;
const dark = (vp: Vp) => ({ colorScheme: 'dark' as const, viewport: VPS[vp] });
const field = (p: Page) => p.locator('.composer textarea');

async function setLang(u: User, l: 'en' | 'ru' | 'uk'): Promise<void> {
  await u.page.evaluate((x) => localStorage.setItem('lang', x), l);
  await u.page.reload();
  await expect(u.page.locator('html')).toHaveAttribute('lang', l);
  await expect(u.page.locator('.chat-bar, .chatlist').first()).toBeVisible({ timeout: 20_000 });
}

/* ------------------------------------------------------------------ 1. pinned chats drag */
for (const vp of ['d', 'm'] as const) {
  test(`1 pinned chats: press and drag reorders smoothly (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(240_000);
    const touch = vp === 'm';
    const a = await adminWithChats(browser, stack, ['Bob', 'Cara', 'Dan'], 'Team', { ...dark(vp), ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    const p = a.page;
    for (const n of ['Bob', 'Cara', 'Dan']) await pinFromMenu(p, n);
    const order = async () => (await rowTitles(p).allTextContents()).map((t) => t.trim());
    await expect.poll(order).toEqual(['Dan', 'Cara', 'Bob', 'Team']);
    const centre = async (t: string) => {
      await settled(p);
      await frames(p);
      const b = (await row(p, t).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height };
    };
    const bobId = (await row(p, 'Bob').getAttribute('data-chat'))!;
    const topOf = () => p.evaluate((id) => document.querySelector(`a.row[data-chat="${id}"]`)!.getBoundingClientRect().top, bobId);
    const bob = await centre('Bob');
    const dan = await centre('Dan');
    const tops: number[] = [];
    const fire = (type: string, x: number, y: number, sel: string) =>
      p.evaluate(([t, px, py, s]) => {
        const el = (s ? document.querySelector(s) : document.body)!;
        el.dispatchEvent(new PointerEvent(t as string, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: px as number, clientY: py as number }));
      }, [type, x, y, sel] as const);
    const sel = `a.row[data-chat="${bobId}"]`;
    const targetY = dan.y - 8;
    if (!touch) {
      await p.mouse.move(bob.x, bob.y);
      await p.mouse.down();
      for (let i = 1; i <= 10; i++) {
        await p.mouse.move(bob.x, bob.y + ((targetY - bob.y) * i) / 10, { steps: 2 });
        tops.push(await topOf());
      }
    } else {
      await fire('pointerdown', bob.x, bob.y, sel);
      await expect(p.locator('.rows > li.lift')).toHaveCount(1); // hold lifts
      for (let i = 1; i <= 10; i++) {
        await fire('pointermove', bob.x, bob.y + ((targetY - bob.y) * i) / 10, '');
        await frames(p);
        tops.push(await topOf());
      }
    }
    await expect(p.locator('.rows.reordering')).toHaveCount(1);
    const neighbour = await p.locator('.rows > li').evaluateAll((lis) => lis.map((l) => (l as HTMLElement).style.transform).filter(Boolean));
    await snap(p, `01-pin-drag-mid-${vp}`);
    // frame sampler around the drop
    await p.evaluate((id) => {
      const w = window as unknown as { __s: number[] };
      w.__s = [];
      const t0 = performance.now();
      const tick = () => {
        w.__s.push(Math.round(document.querySelector(`a.row[data-chat="${id}"]`)!.getBoundingClientRect().top));
        if (performance.now() - t0 < 600) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, bobId);
    if (!touch) await p.mouse.up();
    else await fire('pointerup', bob.x, targetY, '');
    await expect.poll(order).toEqual(['Bob', 'Dan', 'Cara', 'Team']);
    await p.waitForTimeout(700);
    const drop = await p.evaluate(() => (window as unknown as { __s: number[] }).__s);
    note(`item1 ${vp}: dragged-row top while dragging=${tops.map(Math.round).join(',')}; neighbour transforms=${neighbour.length}; drop frames(top)=${[...new Set(drop)].join(',')}`);
    const steps = tops.slice(1).map((v, i) => v - tops[i]!);
    expect(tops[tops.length - 1]!).toBeLessThan(tops[0]!); // it really moved up with the pointer
    expect(Math.max(...steps.map(Math.abs))).toBeLessThan(bob.h * 1.2); // no teleporting between samples
    expect(neighbour.length).toBeGreaterThan(0);
    await snap(p, `01-pin-drag-after-${vp}`);
    // drag back DOWN, below the next pinned chat (another direction)
    if (!touch) {
      const c = await centre('Bob');
      const cara = await centre('Cara');
      await p.mouse.move(c.x, c.y);
      await p.mouse.down();
      await p.mouse.move(c.x, cara.y + 6, { steps: 14 });
      await p.mouse.up();
      await expect.poll(order).toEqual(['Dan', 'Cara', 'Bob', 'Team']);
    }
    await p.reload();
    await expect.poll(order, { timeout: 30_000 }).toHaveLength(4);
    note(`item1 ${vp}: order after reload=${(await order()).join(' > ')}`);
  });
}

/* ------------------------------------------------------------------ 2. buttons / alignment in en ru uk */
const audit = (p: Page) =>
  p.evaluate(() => {
    const out: string[] = [];
    const W = innerWidth;
    const vis = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[inert], [aria-hidden="true"]');
    };
    const lab = (el: Element) => `${el.tagName.toLowerCase()}.${(el.className?.toString() ?? '').split(' ').join('.')} "${(el.textContent ?? '').trim().slice(0, 28)}"`;
    if (document.documentElement.scrollWidth > W + 1) out.push(`page overflows horizontally (${document.documentElement.scrollWidth} > ${W})`);
    const root = document.querySelector('.screen:not(.leaving)') ?? document.body;
    for (const el of root.querySelectorAll('button, a.btn, [role="tab"], [role="radio"]')) {
      if (!vis(el) || el.closest('.folder-tabs')) continue;
      const r = el.getBoundingClientRect();
      if (r.right < 0) continue; // fully off-screen = the list pane parked left of the chat on a phone, not visible to the user
      if (r.right > W + 1 || r.left < -1) out.push(`${lab(el)}: outside viewport (${Math.round(r.left)}..${Math.round(r.right)}) in ${el.parentElement?.className} / ${el.closest('[class]')?.className} aria=${el.getAttribute('aria-label')}`);
      if (el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('photo-btn')) out.push(`${lab(el)}: text clipped (${el.scrollWidth}>${el.clientWidth})`);
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
          const tops = new Set<number>();
          for (let i = m.index!; i < m.index! + m[0].length; i++) {
            const rg = document.createRange();
            rg.setStart(n, i);
            rg.setEnd(n, i + 1);
            const b = rg.getBoundingClientRect();
            if (b.width > 0) tops.add(Math.round(b.top / 4));
          }
          if (tops.size > 1 && m[0].length > 1) out.push(`${lab(el)}: word "${m[0]}" broken across lines`);
        }
      }
    }
    for (const f of document.querySelectorAll('.row-form')) {
      if (!vis(f)) continue;
      const kids = [...f.children].filter(vis).map((c) => c.getBoundingClientRect());
      const mid = kids.map((k) => k.top + k.height / 2);
      if (kids.length > 1 && Math.max(...mid) - Math.min(...mid) > 3) out.push(`${lab(f)}: field and button not centred on one line`);
    }
    return out;
  });
const calm = async (p: Page): Promise<void> => {
  await settled(p);
  await p.waitForTimeout(450);
  await settled(p);
};

for (const l of ['en', 'ru', 'uk'] as const) {
  test(`2 buttons and rows are tidy in ${l} at 320 and 1280 (Save everywhere)`, async ({ browser, stack }) => {
    test.setTimeout(300_000);
    const a = await adminWithChats(browser, stack, ['Bob'], 'Team', dark('d'));
    const p = a.page;
    const problems: string[] = [];
    await p.goto('/folders');
    await p.locator('.row-form').first().locator('input').fill('One');
    await p.locator('.row-form').first().locator('input').press('Enter');
    await expect(p.locator('.folder-item')).toHaveCount(2);
    const team = (await row(p, 'Team').getAttribute('data-chat').catch(() => null)) ?? (await (async () => { await p.goto('/'); return row(p, 'Team').getAttribute('data-chat'); })())!;
    await setLang(a, l);
    const visit = async (what: string, w: number, go: () => Promise<unknown>) => {
      await p.setViewportSize({ width: w, height: w === 320 ? 700 : 800 });
      await go();
      await calm(p);
      const issues = await audit(p);
      for (const x of issues) problems.push(`[${l} ${w}px ${what}] ${x}`);
      await snap(p, `02-${l}-${w}-${what.replace(/\W+/g, '-')}`);
    };
    for (const w of [320, 1280]) {
      await visit('folders-dirty', w, async () => {
        await p.goto('/folders');
        await calm(p);
        // the "new folder" row stays one line; its field is wide enough to read the whole placeholder and the button does not cover it
        const fb = (await p.locator('form.row-form').first().locator('input').boundingBox())!;
        const bt = (await p.locator('form.row-form').first().locator('button').boundingBox())!;
        const need = await p.locator('form.row-form').first().locator('input').evaluate((el: HTMLInputElement) => {
          const c = document.createElement('canvas').getContext('2d')!;
          c.font = getComputedStyle(el).font;
          return c.measureText(el.placeholder).width + 24;
        });
        expect(fb.width, 'new-folder field fits its placeholder').toBeGreaterThanOrEqual(need);
        expect(fb.x + fb.width, 'field and Add button do not overlap').toBeLessThanOrEqual(bt.x + 0.5);
        await p.locator('.folder-item input[type="text"]').first().fill('A rather long folder name!!');
        await expect(p.locator('.folder-item .btn.primary')).toBeVisible();
      });
      await visit('folder-picker', w, async () => {
        await p.locator('.folder-actions .btn').first().click();
        await expect(p.locator('.folder-picker')).toBeVisible();
      });
      await visit('settings', w, () => p.goto('/settings'));
      await visit('profile-bg', w, () => p.goto('/settings/profile-background'));
      await visit('chat-background', w, () => p.goto(`/c/${encodeURIComponent(team)}/background`));
      await visit('group-info', w, async () => {
        await p.goto('/');
        await row(p, 'Team').click();
        await p.locator('.who').click();
      });
      await visit('group-photo-colours', w, async () => {
        await p.getByTestId('group-photo-colors').click();
        await expect(p.getByRole('dialog')).toBeVisible();
        await expect(p.getByTestId('preset-avatar-save')).toBeInViewport(); // Save / Cancel are pinned, not below the fold
        await expect(p.locator('.preset-editor .pe-foot .btn.text')).toBeInViewport();
      });
      await p.keyboard.press('Escape');
      await visit('list', w, () => p.goto('/'));
    }
    // editors that have a Save button: checklist, article (typed commands work in every language)
    for (const w of [320, 1280]) {
      await p.setViewportSize({ width: w, height: 700 });
      await p.goto('/');
      await row(p, 'Bob').click();
      await field(p).click();
      await p.keyboard.type('/todo T');
      await p.keyboard.press('Enter');
      await expect(p.locator('.cd-row .cd-in').first()).toBeVisible();
      await p.keyboard.press('Enter');
      await p.keyboard.type('x');
      await calm(p);
      for (const x of await audit(p)) problems.push(`[${l} ${w}px todo-editor] ${x}`);
      await snap(p, `02-${l}-${w}-todo-editor`);
      await p.keyboard.press('Escape');
      await p.getByRole('alertdialog').locator('button').last().click().catch(() => undefined);
      await p.goto('/');
    }
    note(`item2 ${l}: ${problems.length} layout problems${problems.length ? '\n  ' + problems.join('\n  ') : ''}`);
    expect(problems).toEqual([]);
  });
}

/* ------------------------------------------------------------------ 3. folders */
for (const l of ['en', 'ru'] as const) {
  test(`3 folders: people / groups / manual "Notes", All at the end (${l})`, async ({ browser, stack }) => {
    test.setTimeout(300_000);
    const a = await adminWithChats(browser, stack, ['Bob', 'Cara'], 'Team', dark('d'));
    const p = a.page;
    // a chat nobody joined yet = the "Waiting for someone to join" chat from the owner's screenshot
    await createInvite(a, 'direct');
    await p.goto('/');
    await expect(p.locator('.rows a.row')).toHaveCount(4, { timeout: 20_000 });
    const titles = (await rowTitles(p).allTextContents()).map((t) => t.trim());
    note(`item3 chats in list: ${JSON.stringify(titles)}`);
    if (l !== 'en') await setLang(a, l);
    await p.goto('/folders');
    const mk = async (name: string) => {
      const form = p.locator('.row-form').first();
      await form.locator('input').fill(name);
      await form.locator('button[type="submit"]').click();
      await expect.poll(async () => (await names()).includes(name)).toBe(true);
    };
    const names = () => p.locator('.folder-item:not(.folder-all) input[type="text"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    await mk('Chats');
    await mk('Groups');
    await mk('Notes');
    const idx: Record<string, number> = { Chats: 0, Groups: 1, Notes: 2 };
    const item = (name: string) => p.locator('.folder-item:not(.folder-all)').nth(idx[name]!);
    const pick = async (name: string, fn: () => Promise<void>) => {
      await item(name).locator('.folder-actions .btn').first().click();
      await expect(p.locator('.folder-picker')).toBeVisible();
      await snap(p, `03-${l}-picker-${name}-${p.viewportSize()!.width}`);
      await fn();
      await p.locator('.folder-picker .btn.primary').click();
      await expect(p.locator('.folder-picker')).toHaveCount(0);
    };
    await pick('Chats', async () => {
      await p.getByTestId('folder-direct').check();
    });
    await pick('Groups', async () => {
      await p.getByTestId('folder-groups').check();
    });
    // Notes: only the chat nobody joined (its row has no real title), picked by hand
    await item('Notes').locator('.folder-actions .btn').first().click();
    const labels = await p.locator('.pick-list .pick-row').allInnerTexts();
    note(`item3 manual picker rows: ${JSON.stringify(labels.map((x) => x.trim()))}`);
    const waiting = p.locator('.pick-list .pick-row').filter({ hasNotText: /Bob|Cara|Team/ });
    await expect(waiting).toHaveCount(1);
    await waiting.locator('input').check();
    await p.locator('.folder-picker .btn.primary').click();
    await expect(p.locator('.folder-picker')).toHaveCount(0);
    await calm(p);
    await snap(p, `03-${l}-folders-all-before-move`);
    // desired order: Chats, Groups, Notes, All ; first Notes up one (between Chats and Groups), then back, All to the end
    const order = () => p.locator('.folder-item').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') === 'folder-all' ? 'ALL' : (e.querySelector('input') as HTMLInputElement | null)?.value ?? '?')));
    note(`item3 order initially ${(await order()).join(' > ')}`);
    for (let i = 0; i < 4; i++) {
      if ((await order()).at(-1) === 'ALL') break;
      await p.getByTestId('folder-all').getByRole('button').last().click();
      await calm(p);
    }
    expect((await order()).at(-1)).toBe('ALL');
    const byValue = async (name: string) => { const all = await p.locator('.folder-item').count(); for (let i = 0; i < all; i++) { const it = p.locator('.folder-item').nth(i); if ((await it.locator('input[type="text"]').count()) && (await it.locator('input[type="text"]').inputValue()) === name) return it; } throw new Error('no folder ' + name); };
    await (await byValue('Notes')).getByRole('button').nth(1).click(); // move up
    await calm(p);
    note(`item3 Notes moved up between others: ${(await order()).join(' > ')}`);
    expect((await order()).slice(0, 4)).toEqual(['Chats', 'Notes', 'Groups', 'ALL'].map((x) => x));
    await (await byValue('Notes')).getByRole('button').nth(2).click(); // move down again
    await calm(p);
    expect(await order()).toEqual(['Chats', 'Groups', 'Notes', 'ALL']);
    // each folder says what it includes (no "(0 chats)" / "1 chats")
    await expect(p.getByTestId('folder-summary')).toHaveText(l === 'en' ? ['All direct chats', 'All groups', '1 chat'] : ['Все личные чаты', 'Все группы', '1 чат']);
    await snap(p, `03-${l}-folders-final`);
    await p.goto('/');
    await calm(p);
    const tabNames = await p.locator('.folder-tab bdi').allTextContents();
    note(`item3 tabs: ${tabNames.join(' | ')}`);
    expect(tabNames.slice(0, 3)).toEqual(['Chats', 'Groups', 'Notes']);
    const tabs = p.locator('.folder-tab[role="tab"]');
    const seen: Record<string, string[]> = {};
    for (const name of ['Chats', 'Groups', 'Notes']) {
      await tabs.filter({ hasText: name }).click();
      await calm(p);
      seen[name] = (await rowTitles(p).allTextContents()).map((t) => t.trim());
      await snap(p, `03-${l}-tab-${name}`);
    }
    note(`item3 tab contents: ${JSON.stringify(seen)}`);
    expect(seen.Chats!.filter((x) => x === 'Bob' || x === 'Cara').sort()).toEqual(['Bob', 'Cara']);
    expect(seen.Chats).toHaveLength(3); // + the untitled direct chat nobody joined yet (it IS a direct chat)
    expect(seen.Groups).toEqual(['Team']);
    expect(seen.Notes).toHaveLength(1);
    await p.setViewportSize(VPS.m);
    await calm(p);
    await snap(p, `03-${l}-tabs-375`);
    // is there ANY self / notes chat feature?
    const body = await p.evaluate(() => document.body.innerText);
    note(`item3: any "Notes/Saved messages" feature text on the list screen: ${/saved messages|notes to self|избранное|заметки/i.test(body)}`);
  });
}

/* ------------------------------------------------------------------ 4. colours */
for (const vp of ['d', 'm'] as const) {
  test(`4 colours: group photo presets, my chat colour, my list colour, curated palette (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(300_000);
    const a = await newUser(browser, stack, 'Alice', dark(vp));
    const b = await newUser(browser, stack, 'Bob', dark(vp));
    const c = await newUser(browser, stack, 'Cara', dark(vp));
    await setupAdmin(a, stack);
    const g = await createInvite(a, 'group', 'Team');
    await joinViaLink(b, g);
    await expect(field(b.page)).toBeVisible();
    await a.page.getByRole('button', { name: 'Done' }).click();
    await send(a, 'hello team');
    await expect(b.page.locator('.msg .text', { hasText: 'hello team' })).toBeVisible({ timeout: 20_000 });
    // group photo from a colour
    await a.page.locator('.who').click();
    await a.page.getByTestId('group-photo-colors').click();
    const ed = a.page.getByRole('dialog');
    await expect(ed).toBeVisible();
    await expect(ed.getByRole('radio').nth(5)).toBeVisible();
    const swatches = await ed.getByRole('radio').count();
    note(`item4 ${vp}: group photo colour swatches=${swatches}; free colour inputs=${await a.page.locator('input[type="color"]').count()}`);
    await ed.getByRole('radio', { name: 'Photo from a colour: Coral' }).click();
    await snap(a.page, `04-group-photo-editor-${vp}`);
    await ed.getByRole('button', { name: 'Save' }).click();
    await expect(b.page.locator('.chat-bar .who img.avatar-img, .chat-bar .who .avatar').first()).toBeVisible({ timeout: 20_000 });
    await snap(a.page, `04-group-info-photo-${vp}`);
    // chat colour in the GROUP for Alice only
    await a.page.getByRole('button', { name: 'Chat background' }).click();
    await a.page.getByRole('radio', { name: 'Chat colour: Violet' }).click();
    const sw = await a.page.getByRole('radiogroup', { name: 'Chat colour' }).getByRole('radio').count();
    note(`item4 ${vp}: chat colour swatches=${sw}`);
    await snap(a.page, `04-group-chat-colour-picker-${vp}`);
    await a.page.goBack();
    await a.page.goBack().catch(() => undefined);
    await a.page.goto('/');
    await expect(a.page.locator('.rows a.row[data-cc="violet"]')).toBeVisible({ timeout: 20_000 });
    // list (left panel) colour in Settings, for Alice only
    await openSettingsFromMenu(a.page);
    await a.page.getByRole('radio', { name: 'Chat list colour: Teal' }).click();
    await expect(a.page.locator('.chatlist[data-cc-list="teal"]')).toHaveCount(1);
    await snap(a.page, `04-settings-list-colour-${vp}`);
    await a.page.goto('/');
    const listBg = await a.page.locator('.chatlist').evaluate((e) => getComputedStyle(e).backgroundColor + ' | ' + getComputedStyle(e).backgroundImage.slice(0, 80));
    note(`item4 ${vp}: left panel bg=${listBg}`);
    await snap(a.page, `04-list-teal-and-violet-row-${vp}`);
    // Bob unaffected
    await b.page.goto('/');
    await expect(b.page.locator('.rows a.row[data-cc]')).toHaveCount(0);
    await expect(b.page.locator('.chatlist[data-cc-list]')).toHaveCount(0);
    await snap(b.page, `04-bob-untouched-${vp}`);
    // direct chat too (all chats, not only groups)
    const d = await createInvite(a, 'direct');
    await joinViaLink(c, d);
    await expect(field(c.page)).toBeVisible();
    await a.page.goto('/');
    await row(a.page, 'Cara').click();
    await a.page.locator('.chat-bar .who').click();
    await a.page.getByRole('button', { name: 'Chat background' }).click();
    await a.page.getByRole('radio', { name: 'Chat colour: Coral' }).click();
    await expect(a.page.getByRole('radio', { name: 'Chat colour: Coral' })).toHaveAttribute('aria-checked', 'true');
    await a.page.goto('/');
    await expect(a.page.locator('.rows a.row[data-cc="coral"]')).toBeVisible({ timeout: 20_000 });
    await row(a.page, 'Cara').click();
    await snap(a.page, `04-direct-chat-coral-${vp}`);
    const bub = a.page.locator('.chatview[data-cc="coral"]');
    await expect(bub).toBeVisible();
    await expect(c.page.locator('.chatview[data-cc]')).toHaveCount(0);
  });
}

/* ------------------------------------------------------------------ 5. commands */
const run = async (p: Page, text: string, key = true) => {
  await field(p).click();
  await p.keyboard.type(text);
  if (key) await p.keyboard.press('Enter');
};
const lastWord = (s: string) => s;
for (const [l, vp] of [['en', 'd'], ['en', 'm'], ['ru', 'd']] as const) {
  test(`5 commands /todo /vote /article /file /transfer + paperclip (${l}, ${vp})`, async ({ browser, stack }) => {
    test.setTimeout(300_000);
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { ...dark(vp), ...(vp === 'm' ? { hasTouch: true, isMobile: true } : {}) });
    if (l !== 'en') {
      await setLang(a, l);
      await setLang(b, l);
    }
    const p = a.page;
    const touch = await p.evaluate(() => !matchMedia('(hover: hover) and (pointer: fine)').matches);
    // typing "/" shows what can be executed, nothing is run, text is only in the field
    await field(p).click();
    await p.keyboard.type('/');
    const opts = p.locator('.cmdpop [role="option"]');
    await expect(opts.first()).toBeVisible();
    const names = (await opts.allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    note(`item5 ${l}/${vp}: popup after "/" = ${JSON.stringify(names)}`);
    await expect(p.locator('.cmdpop-foot')).toHaveCount(touch ? 0 : 1); // "Enter to run · Esc to send as text" only where there is a hardware keyboard
    await snap(p, `05-${l}-${vp}-slash-popup`);
    await p.keyboard.type('fi');
    await expect(opts).toHaveCount(1);
    await p.keyboard.press('Escape');
    expect(await field(p).inputValue()).toBe('/fi'); // nothing happened; the user may just not run it
    await field(p).fill('');
    // paperclip lists the same things
    await p.locator('button[aria-haspopup="menu"]').first().click().catch(async () => p.getByRole('button', { name: /Attach|Прикрепить/ }).click());
    await expect(p.locator('.amenu')).toBeVisible();
    const clipNames = (await p.locator('.amenu [role="menuitem"]').allInnerTexts()).map((x) => x.split('\n')[0]!.trim());
    note(`item5 ${l}/${vp}: paperclip = ${JSON.stringify(clipNames)}`);
    await snap(p, `05-${l}-${vp}-paperclip`);
    await p.keyboard.press('Escape');
    // /file -> chooser, /transfer -> its sheet, neither sends text
    await field(p).click();
    await p.keyboard.type('/file');
    const chooser = p.waitForEvent('filechooser');
    if (touch) await opts.first().click();
    else await p.keyboard.press('Enter');
    await chooser;
    expect(await field(p).inputValue()).toBe('');
    await field(p).click();
    await p.keyboard.type('/transfer');
    const tchooser = p.waitForEvent('filechooser', { timeout: 4000 }).then(() => 'file chooser opened').catch(() => 'no file chooser');
    if (touch) await opts.first().click();
    else await p.keyboard.press('Enter');
    note(`item5 ${l}/${vp}: /transfer => ${await tchooser}; dialogs=${await p.getByRole('dialog').count()}; toasts=${JSON.stringify(await p.locator('.toast').allInnerTexts())}`);
    await calm(p);
    await snap(p, `05-${l}-${vp}-transfer`);
    await p.keyboard.press('Escape');
    await p.goto(p.url()); // leave any sheet
    await expect(field(p)).toBeVisible({ timeout: 20_000 });

    // /todo: type, Enter, items, Save -> card for both
    await field(p).click();
    await p.keyboard.type('/todo Shopping');
    if (touch) await opts.first().click();
    else await p.keyboard.press('Enter');
    await expect(p.locator('.cd-row .cd-in').first()).toBeVisible();
    await p.keyboard.press('Enter');
    for (const t of ['Milk', 'Eggs', 'Bread']) {
      await p.keyboard.type(t);
      await p.keyboard.press('Enter');
    }
    await p.keyboard.press('Enter'); // empty last row -> Save focused
    await snap(p, `05-${l}-${vp}-todo-editor`);
    await p.keyboard.press('Enter');
    const todoA = p.getByTestId('todo-card');
    const todoB = b.page.getByTestId('todo-card');
    await expect(todoA).toBeVisible();
    await expect(todoB).toBeVisible({ timeout: 30_000 });
    await expect(todoB).toContainText('Milk');
    await snap(a.page, `05-${l}-${vp}-todo-card-A`);
    await snap(b.page, `05-${l}-${vp}-todo-card-B`);
    await todoB.getByRole('checkbox').first().click();
    await expect(todoA.getByRole('checkbox').first()).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
    // the command text itself was never sent
    const sentTexts = await a.page.locator('.msg .text').allInnerTexts();
    note(`item5 ${l}/${vp}: plain text messages in A's chat = ${JSON.stringify(sentTexts)}`);
    expect(sentTexts.filter((x) => x.startsWith('/'))).toEqual([]);
    expect((await b.page.locator('.msg .text').allInnerTexts()).filter((x) => x.startsWith('/'))).toEqual([]);

    // /vote
    await field(p).click();
    await p.keyboard.type('/vote Dinner?');
    if (touch) await opts.first().click();
    else await p.keyboard.press('Enter');
    await p.locator('input[aria-label^="Option 1"], input[aria-label*="1"]').first().fill('Pizza');
    await p.locator('input[aria-label^="Option 2"], input[aria-label*="2"]').first().fill('Sushi');
    await snap(p, `05-${l}-${vp}-poll-editor`);
    await p.locator('.sheet button.primary, [role="dialog"] button.primary, button.primary').last().click();
    await expect(p.getByTestId('poll-card')).toBeVisible();
    await expect(b.page.getByTestId('poll-card')).toBeVisible({ timeout: 30_000 });
    await b.page.getByTestId('poll-card').getByRole('radio').first().click();
    await expect(p.getByTestId('poll-card')).toContainText(/100%|1/, { timeout: 30_000 });
    await snap(b.page, `05-${l}-${vp}-poll-card-B`);

    // /article, long: preview in chat + reader
    await field(p).click();
    await p.keyboard.type('/article');
    if (touch) await opts.first().click();
    else await p.keyboard.press('Enter');
    await p.locator('.ae-title').fill('Release notes');
    await p.locator('.ae-text').fill('# Release notes\n\nHello **world**, see [docs](https://example.com).\n\n- one\n- two\n\n' + 'More text. '.repeat(150));
    if (touch) await p.getByRole('tab').nth(1).click();
    await snap(p, `05-${l}-${vp}-article-editor`);
    await p.locator('.ae').getByRole('button', { name: /^(Send|Отправить|Надіслати)$/ }).click();
    const artB = b.page.getByTestId('article-card');
    await expect(artB).toBeVisible({ timeout: 30_000 });
    const h = (await artB.locator('.ab-prev').boundingBox())!.height;
    note(`item5 ${l}/${vp}: article preview height=${Math.round(h)}`);
    await snap(b.page, `05-${l}-${vp}-article-card-B`);
    await artB.getByRole('button', { name: /^(Read|Читать|Читати)/ }).click();
    await expect(b.page.locator('.rd')).toBeVisible();
    await snap(b.page, `05-${l}-${vp}-article-reader-B`);
    await b.page.keyboard.press('Escape');
    void lastWord;
    void run;
  });
}

/* ------------------------------------------------------------------ 6. attach menu */
for (const vp of ['d', 'm'] as const) {
  test(`6 attach menu is compact and appears smoothly (${vp})`, async ({ browser, stack }) => {
    const { a } = await pair(browser, stack, 'Alice', 'Bob', dark(vp));
    const p = a.page;
    await p.evaluate(() => {
      const w = window as unknown as { __m: { t: number; o: string; tr: string }[] };
      w.__m = [];
      const t0 = performance.now();
      const tick = () => {
        const m = document.querySelector('.amenu');
        if (m) w.__m.push({ t: Math.round(performance.now() - t0), o: getComputedStyle(m).opacity, tr: getComputedStyle(m).transform });
        if (performance.now() - t0 < 700) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await p.getByRole('button', { name: 'Attach' }).click();
    await expect(p.locator('.amenu')).toBeVisible();
    await p.waitForTimeout(800);
    const series = await p.evaluate(() => (window as unknown as { __m: { t: number; o: string; tr: string }[] }).__m);
    const distinctO = new Set(series.map((s) => s.o));
    note(`item6 ${vp}: frames=${series.length}, distinct opacities=${[...distinctO].slice(0, 8).join(',')}, first transform=${series[0]?.tr}, last=${series.at(-1)?.tr}`);
    const box = (await p.locator('.amenu').boundingBox())!;
    note(`item6 ${vp}: menu ${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)}; viewport ${VPS[vp].width}x${VPS[vp].height}`);
    expect(box.height).toBeLessThan(330);
    expect(box.width).toBeLessThan(260);
    expect(distinctO.size).toBeGreaterThan(1); // it fades / scales in, not a pop
    await snap(p, `06-attach-menu-${vp}`);
  });
}

/* ------------------------------------------------------------------ 7. mic -> camera, hold = round video */
for (const vp of ['d', 'm'] as const) {
  test(`7 mic morphs to camera, hold records a round video, ring = 120 s (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(150_000);
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { ...dark(vp), permissions: ['microphone', 'camera'] });
    const p = a.page;
    const mic = p.getByRole('button', { name: 'Voice message' });
    await snap(p, `07-mic-before-${vp}`);
    await mic.click();
    // sample the icon cross-fade
    const samples: string[] = [];
    for (let i = 0; i < 5; i++) {
      samples.push(await p.locator('.mic-ico').evaluateAll((els) => els.map((e) => `${getComputedStyle(e).opacity}/${getComputedStyle(e).transform === 'none' ? 'none' : 'xf'}`).join(' ')));
      await frames(p);
    }
    note(`item7 ${vp}: icon opacity samples after tap: ${JSON.stringify(samples)}`);
    await settled(p);
    const cam = p.getByRole('button', { name: 'Video message' });
    await expect(cam).toBeVisible();
    await snap(p, `07-camera-icon-${vp}`);
    const bb = (await cam.boundingBox())!;
    const x = bb.x + bb.width / 2;
    const y = bb.y + bb.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await expect(p.locator('.vn-live')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => p.locator('.vn-live video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0)).toBe(true);
    await p.waitForTimeout(3200);
    const ring = await p.evaluate(() => {
      const fg = document.querySelector('.vn-ring-fg') as SVGCircleElement;
      const dash = Number(fg.getAttribute('stroke-dasharray'));
      const off = Number(fg.getAttribute('stroke-dashoffset'));
      const t = document.querySelector('.rec-time')!.textContent!;
      const [mm, ss] = t.split(':').map(Number);
      return { frac: (dash - off) / dash, elapsed: mm! * 60 + ss!, t };
    });
    const impliedMax = ring.elapsed / ring.frac;
    note(`item7 ${vp}: ring frac=${ring.frac.toFixed(4)} at ${ring.t} => implied max = ${impliedMax.toFixed(0)} s`);
    const disc = await p.locator('.vn-live .vn-disc').evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight, r: getComputedStyle(el).borderRadius }));
    expect(disc.r).toBe('50%');
    expect(Math.abs(disc.w - disc.h)).toBeLessThanOrEqual(1);
    await snap(p, `07-recording-${vp}`);
    expect(impliedMax).toBeGreaterThan(100);
    expect(impliedMax).toBeLessThan(140);
    await p.mouse.up();
    await expect(b.page.locator('.vn')).toHaveCount(1, { timeout: 30_000 });
    const bd = await b.page.locator('.vn .vn-disc').evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight, r: getComputedStyle(el).borderRadius }));
    expect(bd.r).toBe('50%');
    // a bare circle: the bubble has no background, frame or shadow; the time chip is inside the circle's bottom half
    const bare = await b.page.locator('.bubble:has(.vn)').evaluate((el) => {
      const c = getComputedStyle(el);
      const disc = el.querySelector('.vn-disc')!.getBoundingClientRect();
      const meta = el.querySelector('.meta')!.getBoundingClientRect();
      return { bg: c.backgroundColor, shadow: c.boxShadow, inside: meta.top > disc.top + disc.height / 2 && meta.bottom < disc.bottom && meta.left > disc.left && meta.right < disc.right };
    });
    expect(bare.bg).toBe('rgba(0, 0, 0, 0)');
    expect(bare.shadow).toBe('none');
    expect(bare.inside).toBe(true);
    await snap(b.page, `07-received-circle-${vp}`);
    if (vp === 'd') {
      // the heart sits next to the circle and a reaction chip lands under it
      const m = b.page.locator('.msg:has(.vn)');
      await m.locator('.bubble').hover();
      const heart = m.locator('.rx-heart');
      await expect(heart).toBeVisible();
      const hb = (await heart.boundingBox())!;
      const db = (await m.locator('.vn-disc').boundingBox())!;
      expect(hb.x - (db.x + db.width), 'heart is close to the circle').toBeLessThan(24);
      await heart.click();
      const chip = m.locator('.rx-row .rx-chip');
      await expect(chip).toBeVisible();
      const db2 = (await m.locator('.vn-disc').boundingBox())!; // the list moves when the chip row appears: measure again
      expect((await chip.boundingBox())!.y).toBeGreaterThanOrEqual(db2.y + db2.height - 1);
      await b.page.mouse.move(900, 300);
      await snap(b.page, `07-received-circle-reaction-${vp}`);
    }
  });
}

/* ------------------------------------------------------------------ 8. menus */
for (const vp of ['d', 'm'] as const) {
  test(`8 message menu (click/tap) and chat-row menu look: no blue frame, no dividers, narrow (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(200_000);
    const opts = { ...dark(vp), ...(vp === 'm' ? { hasTouch: true, isMobile: true } : {}) };
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', opts);
    await send(a, 'menu target text');
    await send(a, 'second line above');
    const msg = b.page.locator('.msg', { has: b.page.locator('.text', { hasText: /^menu target text$/ }) });
    await expect(msg).toBeVisible({ timeout: 30_000 });
    await snap(b.page, `08-before-menu-${vp}`);
    if (vp === 'm') await msg.locator('.bubble').tap();
    else await msg.locator('.bubble').click();
    const menu = b.page.locator('.msg-menu');
    if (!(await menu.isVisible().catch(() => false))) {
      note(`item8 ${vp}: plain left click did NOT open the menu; using right click`);
      await msg.locator('.bubble').click({ button: 'right' });
    }
    await expect(menu).toBeVisible();
    await settled(b.page);
    await p0(b.page);
    const cs = await msg.locator('.bubble').evaluate((e) => {
      const c = getComputedStyle(e);
      return { outline: `${c.outlineStyle} ${c.outlineWidth} ${c.outlineColor}`, shadow: c.boxShadow, border: `${c.borderTopWidth} ${c.borderTopColor}`, bg: c.backgroundColor, filter: c.filter };
    });
    const list = menu.locator('.msg-menu-list, [role="menu"]').first();
    const w = (await menu.boundingBox())!.width;
    const borders = await menu.locator('.msg-menu-item').evaluateAll((els) => els.map((e) => getComputedStyle(e).borderBlockStartWidth + '/' + getComputedStyle(e).borderBottomWidth));
    const seps = await menu.locator('hr, [role="separator"]').count();
    const scrim = await b.page.getByTestId('menu-scrim').evaluate((e) => ({ bd: getComputedStyle(e).backdropFilter, bg: getComputedStyle(e).backgroundColor })).catch(() => null);
    note(`item8 ${vp}: bubble=${JSON.stringify(cs)} menuW=${Math.round(w)} itemBorders=${[...new Set(borders)]} separators=${seps} scrim=${JSON.stringify(scrim)}`);
    void list;
    // the menu never covers the bubble it belongs to (8 px apart) and keeps a viewport margin
    const mb = (await menu.boundingBox())!;
    const bb = (await msg.locator('.bubble').boundingBox())!;
    const gap = mb.y >= bb.y + bb.height ? mb.y - (bb.y + bb.height) : bb.y - (mb.y + mb.height);
    expect(gap, `menu/bubble gap (menu ${JSON.stringify(mb)}, bubble ${JSON.stringify(bb)})`).toBeGreaterThanOrEqual(7.5);
    expect(mb.x).toBeGreaterThanOrEqual(11.5);
    expect(mb.x + mb.width).toBeLessThanOrEqual(VPS[vp].width - 11.5);
    await snap(b.page, `08-message-menu-${vp}`);
    await b.page.keyboard.press('Escape');
    await b.page.goto('/');
    await row(b.page, 'Alice').click({ button: 'right' }).catch(async () => undefined);
    if (vp === 'm') {
      await row(b.page, 'Alice').dispatchEvent('contextmenu');
    }
    const rm = b.page.getByRole('menu', { name: 'Chat actions' });
    if (await rm.isVisible().catch(() => false)) {
      await settled(b.page);
      note(`item8 ${vp}: chat-row menu width=${Math.round((await rm.boundingBox())!.width)}`);
      await snap(b.page, `08-row-menu-${vp}`);
    } else note(`item8 ${vp}: chat-row menu not opened by right click/contextmenu`);
  });
}
async function p0(p: Page): Promise<void> {
  await p.waitForTimeout(350);
}

/* ------------------------------------------------------------------ 9. pinned photo + pin bar order */
for (const vp of ['d', 'm'] as const) {
  test(`9 pinned photo label in the list; pin bar shows the LAST pinned (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(240_000);
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', dark(vp));
    const msgOf = (u: User, t: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${t}$`) }) });
    const bar = (u: User) => u.page.getByTestId('pin-bar');
    const act = async (u: User, t: string, item: string) => {
      await msgOf(u, t).locator('.bubble').click({ button: 'right' });
      await u.page.getByRole('menuitem', { name: item, exact: true }).click();
    };
    const barText = async (u: User) => ((await bar(u).count()) ? ((await bar(u).innerText()).replace(/\s+/g, ' ')) : '(no bar)');
    await send(a, 'AAA older');
    await send(a, 'BBB newer');
    await expect(msgOf(b, 'BBB newer')).toBeVisible({ timeout: 30_000 });
    const seq: string[] = [];
    await act(a, 'AAA older', 'Pin');
    await expect(bar(b)).toContainText('AAA older', { timeout: 20_000 });
    seq.push('pin A -> ' + (await barText(b)));
    await act(a, 'BBB newer', 'Pin');
    await expect(bar(b)).toContainText('BBB newer', { timeout: 20_000 });
    await settled(b.page);
    seq.push('pin B -> ' + (await barText(b)));
    await snap(b.page, `09-pinbar-A-then-B-${vp}`);
    await act(a, 'AAA older', 'Unpin');
    await expect(bar(b)).not.toContainText('Pinned message #', { timeout: 20_000 });
    seq.push('unpin A -> ' + (await barText(b)));
    await act(a, 'AAA older', 'Pin');
    await expect(bar(b)).toContainText('AAA older', { timeout: 20_000 });
    await settled(b.page);
    seq.push('re-pin A -> ' + (await barText(b)) + ' | A-side: ' + (await barText(a)));
    await snap(b.page, `09-pinbar-after-repin-A-${vp}`);
    note(`item9 ${vp}: ${JSON.stringify(seq)}`);
    // photo: send a photo, pin it, look at the list preview
    const jpg = Buffer.from(await a.page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 300;
      const x = c.getContext('2d')!;
      x.fillStyle = '#c33';
      x.fillRect(0, 0, 400, 300);
      x.fillStyle = '#39f';
      x.fillRect(100, 80, 200, 140);
      const blob: Blob = await new Promise((r) => c.toBlob((bb) => r(bb!), 'image/jpeg', 0.9));
      const u = new Uint8Array(await blob.arrayBuffer());
      let st = '';
      for (const ch of u) st += String.fromCharCode(ch);
      return btoa(st);
    }), 'base64');
    await a.page.getByRole('button', { name: 'Attach' }).click();
    const ch = a.page.waitForEvent('filechooser');
    await a.page.getByRole('menuitem', { name: 'Photo' }).click();
    await (await ch).setFiles([{ name: 'p.jpg', mimeType: 'image/jpeg', buffer: jpg }]);
    await expect(a.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
    await a.page.getByRole('button', { name: 'Send' }).click();
    await expect(b.page.locator('.pb .pt').first()).toBeVisible({ timeout: 40_000 });
    const photoBubble = (u: User) => u.page.locator('.msg', { has: u.page.locator('.pb') }).last().locator('.bubble');
    await photoBubble(a).click({ button: 'right' });
    await a.page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(bar(b)).toContainText(/photo/i, { timeout: 20_000 });
    seq.push('pin photo -> ' + (await barText(b)));
    await b.page.goto('/');
    await expect(row(b.page, 'Alice')).toBeVisible();
    await settled(b.page);
    const lbl = await row(b.page, 'Alice').evaluate((r) => {
      const pv = r.querySelector('.pv-label') as HTMLElement | null;
      const txt = r.querySelector('.row-preview') as HTMLElement | null;
      return { text: r.querySelector('.row-preview')?.textContent ?? '', labelColor: pv ? getComputedStyle(pv).color : null, previewColor: txt ? getComputedStyle(txt).color : null };
    });
    note(`item9 ${vp}: list row preview=${JSON.stringify(lbl)}`);
    await snap(b.page, `09-list-after-photo-pin-${vp}`);
    await a.page.goto('/');
    const lblA = await row(a.page, 'Bob').evaluate((r) => ({ text: r.querySelector('.row-preview')?.textContent ?? '', labelColor: r.querySelector('.pv-label') ? getComputedStyle(r.querySelector('.pv-label')!).color : null }));
    note(`item9 ${vp}: pinner's list row preview=${JSON.stringify(lblA)}`);
    await snap(a.page, `09-list-pinner-${vp}`);
    expect(lbl.labelColor).not.toBeNull();
    expect(lbl.labelColor).not.toBe(lbl.previewColor);
  });
}

/* ------------------------------------------------------------------ 10. profile background */
for (const vp of ['d', 'm'] as const) {
  test(`10 profile background: choose, share, friend sees it, off = hidden (${vp})`, async ({ browser, stack }) => {
    test.setTimeout(240_000);
    const { a, b } = await pair(browser, stack, 'Alice', 'Bob', dark(vp));
    await send(a, 'hi');
    await expect(b.page.locator('.msg .text', { hasText: 'hi' })).toBeVisible({ timeout: 30_000 });
    const banner = () => b.page.locator('.screen:not(.leaving) [data-testid="info-backdrop"]');
    const open = async () => {
      await b.page.locator('.chat-bar .who').click();
      await expect(b.page.getByRole('heading', { level: 3 }).first()).toBeVisible();
    };
    await a.page.goto('/');
    await openSettingsFromMenu(a.page);
    await a.page.getByRole('button', { name: /My profile background/ }).click();
    await expect(a.page.getByTestId('pb-preview')).toBeVisible();
    const fx = await a.page.getByRole('radiogroup', { name: 'Animated' }).getByRole('radio').allInnerTexts().catch(() => []);
    const names = await a.page.getByRole('radiogroup', { name: 'Animated' }).getByRole('radio').evaluateAll((e) => e.map((x) => x.getAttribute('aria-label') ?? x.textContent));
    const cols = await a.page.getByRole('radiogroup', { name: 'Colours' }).getByRole('radio').evaluateAll((e) => e.map((x) => x.getAttribute('aria-label') ?? x.textContent));
    const built = await a.page.getByRole('radiogroup', { name: 'Backgrounds' }).getByRole('radio').count().catch(() => 0);
    note(`item10 ${vp}: animated=${JSON.stringify(names)} colours=${cols.length} builtin backgrounds=${built} (fx text ${fx.length})`);
    await a.page.getByRole('radiogroup', { name: 'Animated' }).getByRole('radio', { name: 'Northern lights' }).click();
    await a.page.getByTestId('pb-preview').scrollIntoViewIfNeeded();
    await snap(a.page, `10-picker-${vp}`);
    await a.page.getByTestId('pb-save').click(); // sharing OFF by default
    await expect(a.page.getByTestId('pb-save')).toBeDisabled();
    await open();
    await calm(b.page);
    await expect(banner()).toHaveCount(0);
    await snap(b.page, `10-friend-sees-nothing-while-sharing-off-${vp}`);
    await b.page.goBack();
    await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
    await a.page.getByTestId('pb-save').click();
    await expect(a.page.getByTestId('pb-save')).toBeDisabled();
    await open();
    await expect(banner()).toHaveAttribute('data-bg', 'fx-aurora', { timeout: 20_000 });
    await calm(b.page);
    await snap(b.page, `10-friend-sees-aurora-${vp}`);
    await a.page.getByRole('radiogroup', { name: 'Colours' }).getByRole('radio', { name: 'Ruby' }).click();
    await a.page.getByTestId('pb-save').click();
    await expect(banner()).toHaveAttribute('data-bg', 'c-ruby', { timeout: 20_000 });
    await calm(b.page);
    await snap(b.page, `10-friend-sees-ruby-${vp}`);
    await a.page.getByRole('switch', { name: 'Show my background to my contacts' }).click();
    await a.page.getByTestId('pb-save').click();
    await expect(banner()).toHaveCount(0, { timeout: 20_000 });
    await snap(b.page, `10-friend-sees-nothing-after-off-${vp}`);
  });
}

/* ------------------------------------------------------------------ follow-up a: burst from a fresh group member */
test('A group: a freshly joined member sends 5 messages at once; everyone receives all, no failed/REPLAY rows', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  {
    const round = 1;
    const a = await newUser(browser, stack, `Alice${round}`, dark('d'));
    const b = await newUser(browser, stack, `Bob${round}`, dark('d'));
    const c = await newUser(browser, stack, `Cara${round}`, dark('d'));
    await setupAdmin(a, stack);
    const link = await createInvite(a, 'group', 'Team');
    await joinViaLink(b, link);
    await expect(field(b.page)).toBeVisible();
    await a.page.getByRole('button', { name: 'Done' }).click();
    await joinViaLink(c, link);
    await expect(field(c.page)).toBeVisible();
    for (let i = 0; i < 5; i++) {
      await field(c.page).fill(`burst ${i}`);
      await field(c.page).press('Enter'); // no waiting for acks between the sends
    }
    for (const u of [a, b, c]) {
      await expect(u.page.locator('.msg .text', { hasText: /^burst \d$/ })).toHaveCount(5, { timeout: 60_000 });
      const t = await u.page.locator('.msg .text', { hasText: /^burst \d$/ }).allInnerTexts();
      expect(t).toEqual(['burst 0', 'burst 1', 'burst 2', 'burst 3', 'burst 4']);
      const bad = await u.page.locator('.msg.failed, .msg .failed, .msg.undecryptable, .msg :text-matches("replay|failed|could not|не удалось", "i")').count();
      note(`item a ${u.name}: burst texts ok, failed/replay rows=${bad}`);
      expect(bad).toBe(0);
    }
    await snap(a.page, 'a-group-burst-alice');
    await snap(b.page, 'a-group-burst-bob');
    await snap(c.page, 'a-group-burst-cara-375-not');
  }
});

export type { Browser, Stack };
