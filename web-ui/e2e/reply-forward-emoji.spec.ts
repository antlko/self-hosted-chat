import { createInvite, expect, joinViaLink, newUser, pair, send, setupAdmin, test, frames, type User } from './fixtures';

const msgOf = (u: User, text: string) => u.page.locator('.msg', { has: u.page.locator('.text', { hasText: new RegExp(`^${text}$`) }) });
const box = (u: User) => u.page.getByRole('textbox', { name: 'Message' });

async function chooseFromMenu(u: User, text: string, item: string): Promise<void> {
  await msgOf(u, text).locator('.bubble').click({ button: 'right' });
  await expect(u.page.getByRole('menu', { name: 'Message actions' })).toBeVisible();
  await u.page.getByRole('menuitem', { name: item }).click();
}

test('emoji: insert at the caret, field keeps focus, search in English and Russian, recent survives a reload, Escape closes', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const t = box(a);
  await t.fill('hello world');
  await t.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(5, 5);
  });
  await a.page.getByRole('button', { name: 'Emoji' }).click();
  const pop = a.page.getByRole('dialog', { name: 'Emoji' });
  await expect(pop).toBeVisible();
  await expect(t).toBeFocused(); // a tap on the picker never steals focus (the phone keyboard stays up)
  await pop.getByRole('option').first().click();
  await expect(t).toHaveValue('hello\u{1F600} world');
  await expect(t).toBeFocused();
  // a second one right after, at the new caret
  await pop.getByRole('option').nth(1).click();
  await expect(t).toHaveValue('hello\u{1F600}\u{1F603} world');

  await pop.getByRole('searchbox').fill('smile');
  await expect(pop.getByRole('option', { name: '\u{1F604}' })).toBeVisible();
  await pop.getByRole('searchbox').fill('сердце');
  await expect(pop.getByRole('option').filter({ hasText: '❤' }).first()).toBeVisible();
  await pop.getByRole('option').filter({ hasText: '❤' }).first().click();

  await a.page.keyboard.press('Escape'); // clears the search first
  await expect(pop.getByRole('searchbox')).toHaveValue('');
  await a.page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);

  await t.press('Enter');
  await expect(b.page.locator('.msg .text').last()).toHaveText('hello\u{1F600}\u{1F603}\u2764\uFE0F world');

  // recent: persisted in localStorage, shown first after a reload
  await a.page.reload();
  await expect(box(a)).toBeVisible();
  await a.page.getByRole('button', { name: 'Emoji' }).click();
  const pop2 = a.page.getByRole('dialog', { name: 'Emoji' });
  await expect(pop2.getByRole('group').first()).toHaveAttribute('aria-label', 'Recent');
  await expect(pop2.getByRole('group').first().getByRole('option').first()).toHaveText('❤️');
  // keyboard: arrows move focus between cells
  await pop2.getByRole('searchbox').focus();
  await a.page.keyboard.press('ArrowDown');
  const first = pop2.getByRole('option').first();
  await expect(first).toBeFocused();
  await a.page.keyboard.press('ArrowRight');
  await expect(pop2.getByRole('option').nth(1)).toBeFocused();
  // an outside click closes it
  await a.page.locator('.msglist').click({ position: { x: 5, y: 5 } });
  await expect(pop2).toHaveCount(0);
});

test('reply: bar above the composer, Escape cancels, quote on both sides, deleting the original updates the quote', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'question one');
  await expect(msgOf(b, 'question one')).toBeVisible();
  await expect(msgOf(b, 'question one').locator('.msg-more')).toHaveCount(1); // sequenced

  await chooseFromMenu(b, 'question one', 'Reply');
  const bar = b.page.locator('.reply-bar');
  await expect(bar).toContainText('Reply to Alice');
  await expect(bar).toContainText('question one');
  await expect(box(b)).toBeFocused();
  await b.page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);

  await chooseFromMenu(b, 'question one', 'Reply');
  await expect(bar).toBeVisible();
  await send(b, 'the answer');
  await expect(bar).toHaveCount(0);
  for (const [u, who] of [[a, 'You'], [b, 'Alice']] as const) {
    const m = msgOf(u, 'the answer');
    await expect(m).toBeVisible();
    await expect(m.locator('.quote-name')).toHaveText(who);
    await expect(m.locator('.quote-text')).toHaveText('question one');
  }
  // an unrelated plain message has no quote
  await send(a, 'plain');
  await expect(msgOf(b, 'plain').locator('.quote')).toHaveCount(0);

  // A deletes the original for everyone: the quote follows (resolve-only, nothing was copied into the reply)
  await expect(msgOf(a, 'question one').locator('.msg-more')).toHaveCount(1);
  await msgOf(a, 'question one').locator('.bubble').click({ button: 'right' });
  await a.page.getByRole('menuitem', { name: 'Delete' }).click();
  await a.page.getByRole('button', { name: 'Delete for everyone' }).click();
  for (const u of [a, b]) {
    await expect(msgOf(u, 'the answer').locator('.quote-text')).toHaveText('Message deleted');
    await expect(u.page.getByText('question one')).toHaveCount(0);
  }
});

test('reply, then send a photo: the photo quotes the original on both sides, the bar is cleared, the next text is not a reply', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'look at this');
  await expect(msgOf(b, 'look at this').locator('.msg-more')).toHaveCount(1);
  const jpg = await b.page.evaluate(async () => {
    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 48;
    const x = cv.getContext('2d')!;
    x.fillStyle = '#36a';
    x.fillRect(0, 0, 64, 48);
    const blob: Blob = await new Promise((r) => cv.toBlob((bl) => r(bl!), 'image/jpeg', 0.9));
    let s = '';
    for (const ch of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(ch);
    return btoa(s);
  });
  await chooseFromMenu(b, 'look at this', 'Reply');
  await expect(b.page.locator('.reply-bar')).toBeVisible();
  await b.page.getByRole('button', { name: 'Attach' }).click();
  const chooser = b.page.waitForEvent('filechooser');
  await b.page.getByRole('menuitem', { name: 'Photo' }).click();
  await (await chooser).setFiles([{ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg, 'base64') }]);
  await expect(b.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
  await b.page.getByRole('button', { name: 'Send' }).click();
  await expect(b.page.locator('.reply-bar')).toHaveCount(0);
  for (const [u, who] of [[a, 'You'], [b, 'Alice']] as const) {
    const photo = u.page.locator('.msg', { has: u.page.locator('.pb') });
    await expect(photo).toHaveCount(1, { timeout: 60_000 });
    await expect(photo.locator('.quote-name')).toHaveText(who);
    await expect(photo.locator('.quote-text')).toHaveText('look at this');
  }
  await send(b, 'plain text after');
  await expect(msgOf(a, 'plain text after')).toBeVisible();
  await expect(msgOf(a, 'plain text after').locator('.quote')).toHaveCount(0);
});

test('reply: tapping a quote of a message far outside the loaded window jumps to it and highlights it', async ({ browser, stack }, info) => {
  test.setTimeout(240_000);
  test.skip(info.project.name.startsWith('mobile'), 'desktop projects only');
  const { a, b } = await pair(browser, stack);
  await send(a, 'ancient target');
  await expect(msgOf(b, 'ancient target')).toBeVisible();
  await a.page.evaluate(async () => {
    const ta = document.querySelector('textarea')!;
    for (let i = 1; i <= 300; i++) {
      ta.value = `filler ${i}`;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      if (i % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  });
  await expect(a.page.locator('.msg.out .tick[data-status="pending"]')).toHaveCount(0, { timeout: 120_000 });
  // A scrolls up to the target (older pages load on demand), replies to it, and the reply is the newest message
  const list = a.page.locator('.msglist .vl');
  for (let i = 0; i < 200; i++) {
    if (await msgOf(a, 'ancient target').count()) break;
    await list.evaluate((el) => (el.scrollTop = 0));
    await frames(a.page);
  }
  await expect(msgOf(a, 'ancient target')).toBeVisible();
  await chooseFromMenu(a, 'ancient target', 'Reply');
  await send(a, 'late answer');
  await expect(a.page.locator('.msg .text').last()).toHaveText('late answer');

  // B has read everything before the reload (read marks trail a 300-message burst on a slow runner): a chat with unread messages opens
  // at the "New messages" divider, not at the newest rows, which is a different scenario
  await expect(msgOf(b, 'late answer')).toBeVisible({ timeout: 60_000 });
  await expect(b.page.locator('.row .badge')).toHaveCount(0, { timeout: 60_000 });
  // B reloads: the window is only the newest rows, the target is ~300 messages above
  await b.page.reload();
  await expect(msgOf(b, 'late answer')).toBeVisible({ timeout: 60_000 });
  await expect(msgOf(b, 'ancient target')).toHaveCount(0);
  const quote = msgOf(b, 'late answer').locator('.quote.go');
  await expect(quote).toContainText('ancient target');
  await quote.click();
  await expect(msgOf(b, 'ancient target')).toBeVisible({ timeout: 30_000 });
  await expect(b.page.locator('.msg.flash')).toHaveCount(1);
  await expect(b.page.locator('.msg.flash .text')).toHaveText('ancient target');
  expect(await b.page.locator('.vl-row').count()).toBeLessThan(200); // still virtualized after loading the gap
  // the in-view original is reachable again from the quote below: a second tap just highlights it
  await b.page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(msgOf(b, 'late answer')).toBeVisible();
});

test('forward: text and a photo to another chat; the copy shows "Forwarded from <original sender>", nothing else leaks', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  const c = await newUser(browser, stack, 'Carol');
  await setupAdmin(a, stack);
  await joinViaLink(b, await createInvite(a));
  await expect(box(b)).toBeVisible();
  await expect(a.page.locator('.row', { hasText: 'Bob' })).toBeVisible({ timeout: 30_000 });
  await joinViaLink(c, await createInvite(a));
  await expect(box(c)).toBeVisible();
  await expect(a.page.locator('.row', { hasText: 'Carol' })).toBeVisible({ timeout: 30_000 });

  // B writes to A; A forwards it to Carol
  await send(b, 'from bob with love');
  await a.page.locator('.row', { hasText: 'Bob' }).click();
  await expect(msgOf(a, 'from bob with love')).toBeVisible({ timeout: 30_000 });
  await expect(msgOf(a, 'from bob with love').locator('.msg-more')).toHaveCount(1);
  await chooseFromMenu(a, 'from bob with love', 'Forward');
  const dlg = a.page.getByRole('dialog', { name: 'Forward to' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Send' })).toBeDisabled();
  await dlg.getByRole('searchbox').fill('car');
  await expect(dlg.getByRole('checkbox')).toHaveCount(1);
  await dlg.getByRole('checkbox', { name: /Carol/ }).click();
  await expect(dlg.getByRole('checkbox', { name: /Carol/ })).toHaveAttribute('aria-checked', 'true');
  await dlg.getByRole('button', { name: 'Send' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(a.page.getByText('Forwarded', { exact: true })).toBeVisible();

  const copy = msgOf(c, 'from bob with love');
  await expect(copy).toBeVisible({ timeout: 30_000 });
  await expect(copy.locator('.fwd-h')).toHaveText('Forwarded from Bob');
  await expect(copy.locator('.fwd-h a, .fwd-h img')).toHaveCount(0);
  // Bob never sees the forward (it went to another chat)
  await expect(b.page.getByText('Forwarded from')).toHaveCount(0);

  // a photo: downloaded, decrypted, re-encrypted with a new key and uploaded to the other chat
  const jpg = await a.page.evaluate(async () => {
    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 48;
    const x = cv.getContext('2d')!;
    x.fillStyle = '#3a6';
    x.fillRect(0, 0, 64, 48);
    const blob: Blob = await new Promise((r) => cv.toBlob((bl) => r(bl!), 'image/jpeg', 0.9));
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
  await expect(a.page.locator('.msg.out .pb')).toHaveCount(1, { timeout: 30_000 });
  const photo = a.page.locator('.msg.out', { has: a.page.locator('.pb') });
  await expect(photo.locator('.msg-more')).toHaveCount(1, { timeout: 30_000 });
  await photo.locator('.bubble').click({ button: 'right' });
  await a.page.getByRole('menuitem', { name: 'Forward' }).click();
  const dlg2 = a.page.getByRole('dialog', { name: 'Forward to' });
  await dlg2.getByRole('checkbox', { name: /Carol/ }).click();
  await dlg2.getByRole('button', { name: 'Send' }).click();
  const cPhoto = c.page.locator('.msg.in', { has: c.page.locator('.pb') });
  await expect(cPhoto).toHaveCount(1, { timeout: 60_000 });
  await expect(cPhoto.locator('.fwd-h')).toHaveText('Forwarded from Alice');
  await expect(cPhoto.locator('.pt.loaded .pt-full')).toBeVisible({ timeout: 30_000 });
});
