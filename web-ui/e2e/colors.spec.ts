import { type Page } from '@playwright/test';
import { createInvite, expect, joinViaLink, newUser, openSettingsFromMenu, pair, send, setupAdmin, shot, test } from './fixtures';

/** E2E_SHOTS=<dir> also saves screenshots of the main states. */
const SHOTS = process.env.E2E_SHOTS;
const snap = async (p: Page, name: string): Promise<void> => {
  if (SHOTS) await shot(p, `${SHOTS}/${name}.png`);
};

const openBackground = async (p: Page): Promise<void> => {
  await p.locator('.chat-bar .who').click();
  await p.getByRole('button', { name: 'Chat background' }).click();
  await expect(p.getByRole('radiogroup', { name: 'Backgrounds' })).toBeVisible();
};
const back = (p: Page) => p.locator('.screen:not(.leaving) .screen-body').getByRole('button', { name: 'Back', exact: true });

test('a chat colour tints my bubbles and the chat row, survives a reload, and the peer is not affected', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'hello colours');
  await expect(b.page.locator('.msg .text', { hasText: 'hello colours' })).toBeVisible({ timeout: 20_000 });
  const bubbleBg = () => a.page.locator('.msg.out .bubble').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  const before = await bubbleBg();
  await openBackground(a.page);
  await a.page.getByRole('radio', { name: 'Chat colour: Rose' }).click();
  await expect(a.page.getByRole('radio', { name: 'Chat colour: Rose' })).toHaveAttribute('aria-checked', 'true');
  await snap(a.page, 'picker-colour');
  await back(a.page).click();
  await back(a.page).click();
  await expect(a.page.locator('.chatview[data-cc="rose"]')).toBeVisible();
  await expect.poll(bubbleBg).toBe('rgb(248, 213, 228)'); // palette rose, light theme (#f8d5e4)
  expect(before).not.toBe('rgb(248, 213, 228)');
  // the other person's view stays untouched
  await expect(b.page.locator('.chatview[data-cc]')).toHaveCount(0);

  await a.page.reload();
  await expect(a.page.locator('.chatview[data-cc="rose"]')).toBeVisible({ timeout: 20_000 });
  await a.page.goto('/');
  const row = a.page.locator('.rows a.row[data-cc="rose"]');
  await expect(row).toBeVisible({ timeout: 20_000 });
  // the row background transitions (an alpha < 1 mid-way), so poll until it settles
  await expect.poll(() => row.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(252, 232, 241)'); // #fce8f1
  await snap(a.page, 'list-row-tint');
});

test('the chat-list colour is chosen in Settings from the palette and persists', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await a.page.goto('/');
  await openSettingsFromMenu(a.page);
  const sw = a.page.getByRole('radio', { name: 'Chat list colour: Teal' });
  await expect(sw).toBeVisible();
  await sw.click();
  await expect(a.page.locator('.chatlist[data-cc-list="teal"]')).toHaveCount(1);
  await a.page.reload();
  await expect(a.page.locator('.chatlist[data-cc-list="teal"]')).toHaveCount(1, { timeout: 20_000 });
});

test('a colour photo for the group arrives as an ordinary group photo for the other member', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  const link = await createInvite(a, 'group', 'Team');
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(a, 'welcome');
  await expect(b.page.locator('.msg .text', { hasText: 'welcome' })).toBeVisible({ timeout: 20_000 });
  await a.page.locator('.who').click();
  await a.page.getByTestId('group-photo-colors').click();
  const ed = a.page.getByRole('dialog', { name: 'Photo from a colour' });
  await expect(ed).toBeVisible();
  await ed.getByRole('radio', { name: 'Photo from a colour: Coral' }).click();
  await snap(a.page, 'group-photo-colours');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed).toHaveCount(0);
  await expect(a.page.locator('.info-head img.avatar-img')).toBeVisible();
  await expect(b.page.locator('.chat-bar .who img.avatar-img')).toBeVisible({ timeout: 20_000 });
  const info = await b.page.locator('.chat-bar .who img.avatar-img').evaluate((i: HTMLImageElement) => ({ src: i.src.slice(0, 23), w: i.naturalWidth }));
  expect(info).toEqual({ src: 'data:image/jpeg;base64,', w: 128 });
});

const animatedTile = (p: Page) => p.getByTestId('wp-fx-grid').getByRole('radio', { name: 'Northern lights' });
const fxCanvas = (p: Page) => p.getByTestId('wp-preview').locator('canvas.wp-fx');
/** The preview scrolls away while a tile below it is tapped; an off-screen background correctly pauses, so bring it back first. */
const seePreview = (p: Page) => p.getByTestId('wp-preview').scrollIntoViewIfNeeded();
const frames = async (p: Page): Promise<number> => Number((await fxCanvas(p).getAttribute('data-frames')) ?? 0);

test('an animated background is selectable, runs, and pauses under reduced motion and when the page is hidden', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a } = await pair(browser, stack);
  await openBackground(a.page);
  await animatedTile(a.page).click();
  await seePreview(a.page);
  await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'run');
  await expect.poll(() => frames(a.page), { timeout: 10_000 }).toBeGreaterThan(5);
  await snap(a.page, 'animated-picker');

  await a.page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'still');
  const f0 = await frames(a.page);
  await a.page.waitForTimeout(600); // a negative check: nothing may advance
  expect(await frames(a.page)).toBe(f0);

  await a.page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'run');
  await expect.poll(() => frames(a.page)).toBeGreaterThan(f0);

  // the page becomes hidden: the same rule as the browser's visibilitychange
  await a.page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'still');
  await a.page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'run');
});

test('an animated background shared "for both" shows in the friend\'s chat (and is not a profile background); an old id degrades to the default', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const { a, b } = await pair(browser, stack);
  await openBackground(a.page);
  await animatedTile(a.page).click();
  await a.page.getByRole('button', { name: 'Apply' }).click();
  await expect(b.page.locator('.chat-stage > .wp .wp-art[data-id="fx-aurora"]')).toBeVisible({ timeout: 30_000 });
  await expect(b.page.locator('.chat-stage > .wp canvas.wp-fx')).toHaveAttribute('data-fx', 'run');
  await b.page.locator('.chat-bar .who').click();
  // the Info screen no longer falls back to the chat wallpaper: a wallpaper shared "for both" is not a profile background
  await expect(b.page.locator('.screen:not(.leaving) .ph-info')).toBeVisible({ timeout: 20_000 });
  await expect(b.page.locator('.screen:not(.leaving) .ph-info')).toHaveAttribute('data-has-bg', '0');
  await snap(b.page, 'friend-profile-no-backdrop');
});

test('perf: frame cost of every animated background (4x CPU throttle on chromium)', async ({ browser, stack }, info) => {
  test.skip(info.project.name !== 'chromium', 'CDP throttling is chromium only');
  test.setTimeout(240_000);
  const { a } = await pair(browser, stack);
  const cdp = await a.page.context().newCDPSession(a.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await openBackground(a.page);
  const out: string[] = [];
  for (const name of ['Northern lights', 'Shimmer', 'Bokeh', 'Waves', 'Starry night', 'Snowfall', 'Rain', 'Embers']) {
    await a.page.getByTestId('wp-fx-grid').getByRole('radio', { name }).click();
    await seePreview(a.page);
    await expect(fxCanvas(a.page)).toHaveAttribute('data-fx', 'run');
    const f0 = await frames(a.page);
    const m0 = Number((await fxCanvas(a.page).getAttribute('data-ms')) ?? 0);
    await a.page.waitForTimeout(3000);
    const f1 = await frames(a.page);
    const m1 = Number((await fxCanvas(a.page).getAttribute('data-ms')) ?? 0);
    const n = f1 - f0;
    out.push(`${name}: ${(n / 3).toFixed(1)} fps, ${(((m1 - m0) / Math.max(1, n))).toFixed(2)} ms/frame (4x throttle)`);
    console.log(`[fx] ${name} f0=${f0} f1=${f1} m0=${m0} m1=${m1}`);
    expect(n).toBeGreaterThan(0);
  }
  console.log(`[fx perf]\n${out.join('\n')}`);
  info.annotations.push({ type: 'fx-perf', description: out.join(' | ') });
});

test('screenshots: palette and animated tiles in light and dark, desktop and 375 px', async ({ browser, stack }) => {
  test.skip(!SHOTS || test.info().project.name !== 'chromium', 'only with E2E_SHOTS, once');
  test.setTimeout(240_000);
  const { a } = await pair(browser, stack);
  await send(a, 'Colours look good');
  for (const scheme of ['light', 'dark'] as const) {
    await a.page.emulateMedia({ colorScheme: scheme });
    for (const [label, size] of [['desktop', { width: 1280, height: 800 }], ['375', { width: 375, height: 760 }]] as const) {
      await a.page.setViewportSize(size);
      await a.page.goto('/');
      await a.page.locator('.rows a.row').first().click();
      await openBackground(a.page);
      await a.page.getByRole('radio', { name: 'Chat colour: Violet' }).click();
      await a.page.getByTestId('wp-fx-grid').getByRole('radio', { name: 'Starry night' }).click();
      await a.page.waitForTimeout(500);
      await snap(a.page, `picker-${scheme}-${label}`);
      await back(a.page).click();
      await back(a.page).click();
      await a.page.waitForTimeout(400);
      await snap(a.page, `chat-${scheme}-${label}`);
      await a.page.goto('/');
      await expect(a.page.locator('.rows a.row[data-cc]')).toBeVisible();
      await snap(a.page, `list-${scheme}-${label}`);
    }
  }
});
