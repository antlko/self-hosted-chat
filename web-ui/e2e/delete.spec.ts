import { expect, pair, send, test, type User } from './fixtures';

const bubbleOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.getByText(text, { exact: true }) });

/** The visible, no-long-press path: hover (or focus) the message and press its "..." button, then choose Delete. */
async function chooseDelete(u: User, text: string, via: 'button' | 'rightclick') {
  const msg = bubbleOf(u, text);
  if (via === 'button') {
    await msg.hover();
    await msg.getByRole('button', { name: 'Message actions' }).click();
  } else await msg.locator('.bubble').click({ button: 'right' });
  await expect(u.page.getByRole('menu', { name: 'Message actions' })).toBeVisible();
  await u.page.getByRole('menuitem', { name: 'Delete' }).click();
  const dlg = u.page.getByRole('dialog', { name: 'Delete this message?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  return dlg;
}

test('A deletes for everyone: B sees "Message deleted" without reload and the text is gone everywhere', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'keep this');
  await send(a, 'oops wrong chat');
  await expect(bubbleOf(b, 'oops wrong chat')).toBeVisible();
  await expect(b.page.locator('.msg .text')).toHaveCount(2);

  const dlg = await chooseDelete(a, 'oops wrong chat', 'button');
  await expect(dlg.getByRole('button')).toHaveText(['Delete for everyone', 'Delete only for me', 'Cancel']);
  // Cancel is a no-op
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(bubbleOf(a, 'oops wrong chat')).toBeVisible();
  // focus is back on the "..." button of that message
  await expect(bubbleOf(a, 'oops wrong chat').getByRole('button', { name: 'Message actions' })).toBeFocused();

  const dlg2 = await chooseDelete(a, 'oops wrong chat', 'rightclick');
  await dlg2.getByRole('button', { name: 'Delete for everyone' }).click();
  await expect(dlg2).toHaveCount(0);
  for (const u of [a, b]) {
    await expect(u.page.locator('.msg.tomb')).toHaveCount(1);
    await expect(u.page.locator('.msg.tomb')).toContainText('Message deleted');
    await expect(u.page.getByText('oops wrong chat')).toHaveCount(0);
    await expect(bubbleOf(u, 'keep this')).toBeVisible();
    await expect(u.page.locator('.msg.tomb .msg-more, .msg.tomb [role="button"]')).toHaveCount(0);
  }
  // the chat list row falls back to the previous message (the text is nowhere on the page: no preview, no live region)
  await expect(b.page.locator('.row').first()).toContainText('keep this');
});

test('B deletes a received message for me: A still has it; it stays gone after a reload', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'hello Bob');
  await send(a, 'second one');
  await expect(bubbleOf(b, 'second one')).toBeVisible();

  const dlg = await chooseDelete(b, 'hello Bob', 'rightclick');
  await expect(dlg.getByRole('button')).toHaveText(['Delete for me', 'Cancel']);
  await dlg.getByRole('button', { name: 'Delete for me' }).click();
  await expect(b.page.getByText('hello Bob')).toHaveCount(0);
  await expect(b.page.locator('.msg.tomb')).toHaveCount(0); // for me: no trace, not even a tombstone
  await expect(bubbleOf(a, 'hello Bob')).toBeVisible();
  await a.page.waitForTimeout(500);
  await expect(bubbleOf(a, 'hello Bob')).toBeVisible();
  await expect(a.page.locator('.msg.tomb')).toHaveCount(0);

  await b.page.reload();
  await expect(bubbleOf(b, 'second one')).toBeVisible();
  await expect(b.page.getByText('hello Bob')).toHaveCount(0);
});

test('own message: "Delete only for me" keeps it for B; received messages offer no "for everyone"', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'mine only');
  await expect(bubbleOf(b, 'mine only')).toBeVisible();
  const dlg = await chooseDelete(a, 'mine only', 'button');
  await dlg.getByRole('button', { name: 'Delete only for me' }).click();
  await expect(a.page.getByText('mine only')).toHaveCount(0);
  await a.page.waitForTimeout(500);
  await expect(bubbleOf(b, 'mine only')).toBeVisible();
  await expect(b.page.locator('.msg.tomb')).toHaveCount(0);
});

test('a deleted photo disappears for B and the uploader asks the server to drop the blob', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const jpg = await a.page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 48;
    const x = c.getContext('2d')!;
    x.fillStyle = '#c33';
    x.fillRect(0, 0, 64, 48);
    const blob: Blob = await new Promise((r) => c.toBlob((bl) => r(bl!), 'image/jpeg', 0.9));
    let s = '';
    for (const ch of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(ch);
    return btoa(s);
  });
  await a.page.getByRole('button', { name: 'Attach' }).click();
  const chooser = a.page.waitForEvent('filechooser');
  await a.page.getByRole('menuitem', { name: 'Photo' }).click();
  await (await chooser).setFiles([{ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg, 'base64') }]);
  await expect(a.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(b.page.locator('.msg.in .pb')).toHaveCount(1, { timeout: 30_000 });
  await expect(b.page.locator('.pb .pt.loaded .pt-full')).toBeVisible({ timeout: 30_000 });

  const del = a.page.waitForRequest((r) => r.method() === 'DELETE' && /\/api\/media\//.test(r.url()));
  const msg = a.page.locator('.msg.out');
  await expect(msg.locator('.msg-more')).toHaveCount(1, { timeout: 30_000 }); // sequenced by the server
  await msg.hover();
  await msg.getByRole('button', { name: 'Message actions' }).click();
  await a.page.getByRole('menuitem', { name: 'Delete' }).click();
  await a.page.getByRole('button', { name: 'Delete for everyone' }).click();
  await del;
  await expect(b.page.locator('.msg.tomb')).toHaveCount(1);
  await expect(b.page.locator('.msg.in .pb')).toHaveCount(0);
  await expect(a.page.locator('.msg.out .pb')).toHaveCount(0);
});
