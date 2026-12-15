import type { Page } from '@playwright/test';
import { adminWithChats, pinFromMenu, row, rowTitles, snap } from './chatsetup';
import { expect, frames, settled, test } from './fixtures';

/** Pinned chats: reorder by press-and-drag (mouse: direct; touch: hold first), Alt+Up / Alt+Down, the row menu; the order persists. Only the pinned block moves. */
const order = async (p: Page) => (await rowTitles(p).allTextContents()).map((t) => t.trim());
const centre = async (p: Page, title: string) => {
  await settled(p); // a reorder is animated (FLIP): measure once the rows stopped moving
  await frames(p);
  const b = (await row(p, title).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height };
};

test('desktop: drag a pinned chat above another with the mouse; neighbours slide; it cannot leave the pinned block; the order survives a reload', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const a = await adminWithChats(browser, stack, ['Bob', 'Cara', 'Dan'], 'Team', { colorScheme: 'dark', viewport: { width: 1100, height: 760 } });
  const p = a.page;
  for (const n of ['Bob', 'Cara', 'Dan']) await pinFromMenu(p, n); // newest pin first: Dan, Cara, Bob
  await expect.poll(() => order(p)).toEqual(['Dan', 'Cara', 'Bob', 'Team']);

  // grab Bob (3rd) and pull it above Dan (1st)
  const bob = await centre(p, 'Bob');
  const dan = await centre(p, 'Dan');
  await p.mouse.move(bob.x, bob.y);
  await p.mouse.down();
  await p.mouse.move(bob.x, bob.y - 12, { steps: 3 });
  await expect(p.locator('.rows.reordering')).toHaveCount(1);
  await expect(p.locator('.rows > li.dragging')).toHaveCount(1);
  await p.mouse.move(bob.x, dan.y - 8, { steps: 12 });
  // the neighbours have slid down by one row (transform only; the DOM order has not changed yet)
  await expect.poll(async () => p.locator('.rows > li').first().evaluate((li) => (li as HTMLElement).style.transform)).toContain('translateY');
  await snap(p, 'g1-pinned-drag-desktop-dark');
  await p.mouse.up();
  await expect.poll(() => order(p)).toEqual(['Bob', 'Dan', 'Cara', 'Team']);
  await expect(p.locator('.rows.reordering')).toHaveCount(0);
  await expect(p.locator('.rows > li[style*="transform"]')).toHaveCount(0); // the inline transforms are gone once the list re-rendered
  await expect(p).toHaveURL(/\/$/); // the drag did not open the chat underneath

  // only the pinned block is reorderable: dragging Cara far below, past the unpinned "Team", stops at the end of the block
  const cara = await centre(p, 'Cara');
  const team = await centre(p, 'Team');
  await p.mouse.move(cara.x, cara.y);
  await p.mouse.down();
  await p.mouse.move(cara.x, team.y + 60, { steps: 12 });
  await p.mouse.up();
  await expect.poll(() => order(p)).toEqual(['Bob', 'Dan', 'Cara', 'Team']);
  await expect(p.locator('.rows > li[style*="transform"]')).toHaveCount(0);

  // a plain click still opens the chat
  await row(p, 'Dan').click();
  await expect(p.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await p.goto('/');
  await expect(row(p, 'Bob')).toBeVisible();

  // persistence: reload
  await p.reload();
  await expect.poll(() => order(p), { timeout: 30_000 }).toEqual(['Bob', 'Dan', 'Cara', 'Team']);
});

test('keyboard (Alt+Down / Alt+Up) and the row menu (Move up / Move down) reorder pinned chats', async ({ browser, stack }) => {
  test.setTimeout(200_000);
  const a = await adminWithChats(browser, stack, ['Bob', 'Cara'], 'Team');
  const p = a.page;
  for (const n of ['Bob', 'Cara', 'Team']) await pinFromMenu(p, n); // Team, Cara, Bob
  await expect.poll(() => order(p)).toEqual(['Team', 'Cara', 'Bob']);
  await row(p, 'Team').focus();
  await p.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => order(p)).toEqual(['Cara', 'Team', 'Bob']);
  await expect(row(p, 'Team')).toBeFocused(); // focus follows the moved row
  await p.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => order(p)).toEqual(['Cara', 'Bob', 'Team']);
  await p.keyboard.press('Alt+ArrowDown'); // at the end: nothing
  await p.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(p)).toEqual(['Cara', 'Team', 'Bob']);

  await row(p, 'Bob').click({ button: 'right' });
  const menu = p.getByRole('menu', { name: 'Chat actions' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Unpin', 'Move up', 'Archive', 'Delete chat']); // last pin: no "Move down"
  await menu.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(() => order(p)).toEqual(['Cara', 'Bob', 'Team']);
  await p.reload();
  await expect.poll(() => order(p), { timeout: 30_000 }).toEqual(['Cara', 'Bob', 'Team']);
});

test('touch (375 px): press and hold lifts a pinned row, then dragging moves it; a move before the hold only scrolls', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const a = await adminWithChats(browser, stack, ['Bob', 'Cara', 'Dan'], undefined, { colorScheme: 'dark', viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  const p = a.page;
  for (const n of ['Bob', 'Cara', 'Dan']) await pinFromMenu(p, n);
  await expect.poll(() => order(p)).toEqual(['Dan', 'Cara', 'Bob']);
  // synthetic touch pointer events (Playwright has no touch drag): the same events a finger makes
  const fire = (type: string, x: number, y: number, target: string) =>
    p.evaluate(
      ([t, px, py, sel]) => {
        const el = (sel ? document.querySelector(sel) : document.body)!;
        el.dispatchEvent(new PointerEvent(t as string, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: px as number, clientY: py as number }));
      },
      [type, x, y, target] as const,
    );
  const bob = await centre(p, 'Bob');
  const dan = await centre(p, 'Dan');
  const bobSel = `a.row[data-chat="${await row(p, 'Bob').getAttribute('data-chat')}"]`;
  // a move before the hold: a scroll, nothing starts
  await fire('pointerdown', bob.x, bob.y, bobSel);
  await fire('pointermove', bob.x, bob.y - 30, '');
  await fire('pointerup', bob.x, bob.y - 30, '');
  await expect(p.locator('.rows.reordering')).toHaveCount(0);
  // hold: the row lifts, then it follows the finger
  await fire('pointerdown', bob.x, bob.y, bobSel);
  await expect(p.locator('.rows > li.lift')).toHaveCount(1);
  await fire('pointermove', bob.x, bob.y - 20, '');
  await expect(p.locator('.rows.reordering')).toHaveCount(1);
  await fire('pointermove', bob.x, dan.y - 6, '');
  await snap(p, 'g1-pinned-drag-mobile-dark');
  await fire('pointerup', bob.x, dan.y - 6, '');
  await expect.poll(() => order(p)).toEqual(['Bob', 'Dan', 'Cara']);
  await expect(p.locator('.rows.reordering')).toHaveCount(0);
});
