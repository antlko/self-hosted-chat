import { expect, createInvite, pair, seededStorage, send, test, settled, shot } from './fixtures';

const width = (loc: import('@playwright/test').Locator) => loc.evaluate((e) => Math.round(e.getBoundingClientRect().width));

test('7a. sidebar: drag, clamp to 70 % of the window, snap to the rail, persisted, double-click toggles, keyboard', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  const { a } = await pair(browser, stack);
  const p = a.page;
  const side = p.locator('.sidebar');
  const handle = p.locator('.resizer');
  const drag = async (dx: number) => {
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 200;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx / 2, y, { steps: 4 });
    await p.mouse.move(x + dx, y, { steps: 4 });
    await p.mouse.up();
    await settled(p);
  };
  expect(await width(side)).toBe(340);
  await drag(60);
  expect(await width(side)).toBe(400);
  await drag(600);
  const max = await p.evaluate(() => Math.max(260, Math.min(Math.floor(innerWidth * 0.7), innerWidth - 320)));
  expect(await width(side)).toBe(max);
  await drag(-2000);
  expect(await width(side)).toBe(80);
  await p.reload();
  await expect(p.locator('.sidebar')).toBeVisible();
  expect(await width(p.locator('.sidebar'))).toBe(80);
  await p.locator('.resizer').dblclick();
  expect(await width(p.locator('.sidebar'))).toBe(340);
  await p.locator('.resizer').focus();
  await p.keyboard.press('ArrowRight');
  expect(await width(p.locator('.sidebar'))).toBe(356);
  await p.keyboard.press('End');
  expect(await width(p.locator('.sidebar'))).toBe(max);
  expect(await p.evaluate(() => localStorage.getItem('sidebar-w'))).toBe(String(max));
});

test('7b. selected row = accent, hover = lighter; composer grows and shrinks; Enter/Shift+Enter', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  const { a } = await pair(browser, stack);
  const p = a.page;
  await createInvite(a); // second chat -> selected row differs from the other one
  await p.getByRole('button', { name: 'Back' }).click();
  await settled(p);
  const rows = p.locator('.row');
  await expect(rows).toHaveCount(2);
  const sel = p.locator('.row.selected');
  const other = p.locator('.row:not(.selected)').first();
  const bg = (l: import('@playwright/test').Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
  const selBg = await bg(sel);
  const idle = await bg(other);
  await other.hover();
  await settled(p);
  const hov = await bg(other);
  expect(hov).not.toBe(idle);
  expect(hov).not.toBe(selBg);
  expect(selBg).not.toBe(idle);
  await shot(p, `e2e/screenshots/${info.project.name}-list-hover.png`);

  await p.locator('.row', { hasText: 'Bob' }).click();
  const box = p.getByRole('textbox', { name: 'Message' });
  const h0 = (await box.boundingBox())!.height;
  await box.fill(Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n'));
  await settled(p);
  const h1 = (await box.boundingBox())!.height;
  const vh = await p.evaluate(() => window.innerHeight);
  expect(h1).toBeGreaterThan(h0 + 40);
  expect(h1).toBeLessThanOrEqual(vh * 0.4 + 2);
  await p.getByRole('button', { name: 'Send' }).click();
  await settled(p);
  expect((await box.boundingBox())!.height).toBeLessThan(h0 + 2);
  await expect(p.locator('.msg.out .text').last()).toContainText('line 11');
  // Enter sends, Shift+Enter inserts a newline; focus stays in the field
  await box.fill('shifted');
  await box.press('Shift+Enter');
  await box.type('second');
  await expect(box).toHaveValue('shifted\nsecond');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await expect(p.locator('.msg.out .text').last()).toHaveText('shifted\nsecond');
  void send;
});

test('8. reduced motion: nothing moves; surfaces marked .rm-fade swap with a 120 ms opacity-only fade', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'));
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { reducedMotion: 'reduce' });
  await a.page.goto('/settings');
  const scr = a.page.locator('.screen');
  await expect(scr).toBeVisible();
  // the screen is an .rm-fade surface: no slide, a short fade instead
  const fade = await scr.evaluate((e) => ({ name: getComputedStyle(e).animationName, dur: parseFloat(getComputedStyle(e).animationDuration) }));
  expect(fade.name).toBe('rm-fade-in');
  expect(fade.dur).toBeGreaterThan(0.1);
  expect(fade.dur).toBeLessThan(0.15);
  // everything else is still switched off
  const other = await a.page.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
    return parseFloat(getComputedStyle(el).animationDuration);
  });
  expect(other).toBeLessThan(0.001);
  const b2 = await browser.newContext({ baseURL: stack.url, reducedMotion: 'no-preference' });
  const p2 = await b2.newPage();
  await p2.goto('/');
  const d2 = await p2.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'screen';
    document.body.appendChild(el);
    return parseFloat(getComputedStyle(el).animationDuration);
  });
  expect(d2).toBeGreaterThan(0.15);
});

test('malformed invite fragments show a calm error with one recovery action', async ({ browser, stack }) => {
  const ctx = await browser.newContext({ baseURL: stack.url, storageState: seededStorage(stack.url) });
  const p = await ctx.newPage();
  await p.goto('/j#%');
  await expect(p.getByRole('alert')).toHaveText('This is not an invite link');
  expect(new URL(p.url()).hash).toBe(''); // fragment removed from the address bar
  await p.getByRole('button', { name: 'Enter another link' }).click();
  await p.getByRole('button', { name: 'Start' }).click(); // back on the landing page
  await expect(p.getByLabel('Invite link')).toBeVisible();
  await p.goto('/setup#%E0%A4');
  await expect(p.getByRole('alert')).toBeVisible();
});
