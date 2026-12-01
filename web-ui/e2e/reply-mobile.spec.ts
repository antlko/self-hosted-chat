import { expect, pair, send, test } from './fixtures';

test('mobile: swipe right on a bubble starts a reply; the emoji button keeps the field focused; picker fits at 320 px without layout jump', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'swipe me');
  const msg = b.page.locator('.msg', { has: b.page.locator('.text', { hasText: /^swipe me$/ }) });
  await expect(msg).toBeVisible();
  await expect(msg.locator('.bubble.can-act')).toHaveCount(1);
  // touch pointer events straight on the bubble (Playwright has no swipe primitive)
  await msg.locator('.bubble').evaluate(async (el) => {
    const r = el.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const fire = (type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0, clientX: x, clientY: y }));
    const x0 = Math.max(60, r.left + 20);
    fire('pointerdown', x0);
    for (let dx = 10; dx <= 120; dx += 10) {
      fire('pointermove', x0 + dx);
      await new Promise((res) => setTimeout(res, 8));
    }
    fire('pointerup', x0 + 120);
  });
  await expect(b.page.locator('.reply-bar')).toContainText('Reply to Alice');
  await b.page.getByRole('button', { name: 'Cancel reply' }).click();

  await b.page.setViewportSize({ width: 320, height: 640 });
  const field = b.page.getByRole('textbox', { name: 'Message' });
  await field.fill('x');
  await field.focus();
  const before = await b.page.locator('.composer').boundingBox();
  await b.page.getByRole('button', { name: 'Emoji' }).tap();
  const pop = b.page.getByRole('dialog', { name: 'Emoji' });
  await expect(pop).toBeVisible();
  await expect(field).toBeFocused(); // the keyboard would stay open
  const pb = (await pop.boundingBox())!;
  expect(pb.x).toBeGreaterThanOrEqual(0);
  expect(pb.x + pb.width).toBeLessThanOrEqual(320);
  const after = await b.page.locator('.composer').boundingBox();
  expect(after!.y).toBe(before!.y); // opening the picker does not move the composer
  expect(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await pop.getByRole('option').first().tap();
  await expect(field).toHaveValue('x\u{1F600}');
  await expect(field).toBeFocused();
});
