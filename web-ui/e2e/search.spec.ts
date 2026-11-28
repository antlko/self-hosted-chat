import type { Page } from '@playwright/test';
import { type User, createInvite, expect, joinViaLink, newUser, pair, send, test } from './fixtures';

const field = (p: Page) => p.getByRole('searchbox', { name: 'Search', exact: true });
const rows = (p: Page) => p.locator('.sr-row');

/** A (admin) has a direct chat with B and a group with C. Returns A's page plus the chat titles. */
async function world(browser: Parameters<typeof pair>[0], stack: Parameters<typeof pair>[1]) {
  const { a, b } = await pair(browser, stack);
  // direct chat messages (both directions)
  await send(a, 'Meeting at the Quokka cafe tomorrow');
  await send(a, 'the quick brown fox');
  await expect(b.page.locator('.msg .text').last()).toHaveText('the quick brown fox');
  await send(b, 'quokka sounds great');
  await send(a, 'Ёлка зелёная в углу');
  await send(a, 'another quokka sighting, quokkas everywhere');
  await expect(a.page.locator('.msg .text').last()).toHaveText('another quokka sighting, quokkas everywhere');
  // second chat: a group with C
  await a.page.goto('/');
  const link = await createInvite(a, 'group', 'Team');
  const c = await newUser(browser, stack, 'Carol');
  await joinViaLink(c, link);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 30_000 });
  await send(a, 'Quokka plan for the team');
  await send(a, 'unrelated lunch note');
  await expect(c.page.locator('.msg .text').last()).toHaveText('unrelated lunch note');
  return { a, b, c };
}

async function atRestHasNoPlaintext(page: Page, words: string[]): Promise<{ records: number; bytes: number }> {
  return page.evaluate(async (needles) => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('chat-search');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const enc = new TextEncoder();
    const hay: Uint8Array[] = [];
    let records = 0;
    for (const name of Array.from(db.objectStoreNames)) {
      const st = db.transaction(name).objectStore(name);
      const vals = await new Promise<unknown[]>((res) => ((st.getAll().onsuccess = (e) => res((e.target as IDBRequest).result as unknown[]))));
      const keys = await new Promise<unknown[]>((res) => ((st.getAllKeys().onsuccess = (e) => res((e.target as IDBRequest).result as unknown[]))));
      records += vals.length;
      for (const v of vals) if (v instanceof Uint8Array) hay.push(v);
      hay.push(enc.encode(JSON.stringify(keys)));
    }
    db.close();
    const has = (h: Uint8Array, n: Uint8Array): boolean => {
      outer: for (let i = 0; i + n.length <= h.length; i++) {
        for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer;
        return true;
      }
      return false;
    };
    for (const w of needles) for (const h of hay) if (has(h, enc.encode(w))) throw new Error(`plaintext "${w}" found at rest`);
    return { records, bytes: hay.reduce((s, h) => s + h.length, 0) };
  }, words);
}

test('S6: global search across two chats, highlight, jump, in-chat navigation, reload, calm empty state, no plaintext at rest', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a } = await world(browser, stack);
  const page = a.page;
  await page.goto('/');
  await expect(page.locator('.row')).toHaveCount(2);

  // --- global search finds matches in both chats (retry: the index opens ~1 s after the app is ready) ---
  await field(page).fill('quokka');
  await expect(rows(page)).toHaveCount(4, { timeout: 30_000 }); // 3 in the direct chat (one prefix hit "quokkas" is in the same message) + 1 in the group
  await expect(rows(page).first().locator('mark').first()).toHaveText(/quokka/i);
  const titles = await rows(page).locator('.sr-title').allInnerTexts();
  expect(new Set(titles).size).toBe(2);
  await expect(page.locator('.row')).toHaveCount(0); // the chat rows are replaced by results

  // folding: ё/е, case
  await field(page).fill('елка');
  await expect(rows(page)).toHaveText([/Ёлка зелёная/]);
  await expect(rows(page).first().locator('mark')).toHaveText('Ёлка');

  // phrase + AND
  await field(page).fill('"quick brown"');
  await expect(rows(page)).toHaveText([/the quick brown fox/]);
  await field(page).fill('quokka cafe ');
  await expect(rows(page)).toHaveText([/Meeting at the Quokka cafe/]);

  // typo tolerance (>= 5 letters)
  await field(page).fill('quokkaa ');
  await expect(rows(page).first()).toContainText(/quokka/i);

  // --- tap a result in the group: the chat opens at that message, with the brief highlight ---
  await field(page).fill('quokka plan');
  await expect(rows(page)).toHaveText([/Quokka plan for the team/]);
  // The highlight lives 1.4 s: under load the assertions below can run after it ended. Record it when it STARTS instead of polling for it.
  await page.evaluate(() => {
    const w = window as unknown as { __flash: unknown };
    w.__flash = null;
    document.addEventListener(
      'animationstart',
      (ev) => {
        const e = ev as AnimationEvent;
        if (!e.animationName.startsWith('cs-flash')) return;
        const an = document.getAnimations().find((x) => (x as CSSAnimation).animationName === e.animationName);
        const fx = an?.effect as KeyframeEffect | undefined;
        w.__flash = an && fx ? { pseudo: fx.pseudoElement, playState: an.playState, ms: fx.getTiming().duration } : { missing: true };
      },
      { capture: true },
    );
  });
  await rows(page).first().click();
  await expect(page.locator('.cs-pane')).toBeVisible();
  const target = page.locator('.cs-target .text');
  await expect(target).toContainText('Quokka plan for the team');
  await expect(target.locator('mark')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __flash: unknown }).__flash)).not.toBeNull();
  const flash = (await page.evaluate(() => (window as unknown as { __flash: unknown }).__flash)) as { pseudo?: string; playState?: string; ms?: number; missing?: boolean };
  // the highlight is a real running animation on the target row (opacity overlay), not just a class
  expect(flash.missing).toBeUndefined();
  expect(flash.pseudo).toBe('::before');
  expect(['running', 'pending']).toContain(flash.playState);
  expect(flash.ms).toBe(1400);
  await page.getByRole('button', { name: 'Close search' }).click();
  await expect(page.locator('.cs-pane')).toHaveCount(0);

  // --- in-chat search with next / previous ---
  await field(page).fill('');
  await page.locator('.row', { hasText: 'Bob' }).click();
  await page.getByRole('button', { name: 'Search in chat' }).click();
  const inChat = page.getByRole('searchbox', { name: 'Search in this chat' });
  await inChat.fill('quokka');
  await expect(page.getByTestId('cs-count')).toHaveText('3 of 3', { timeout: 20_000 });
  await expect(page.locator('.cs-target .text')).toContainText('another quokka sighting');
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expect(page.getByTestId('cs-count')).toHaveText('2 of 3');
  await expect(page.locator('.cs-target .text')).toContainText('quokka sounds great');
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expect(page.getByTestId('cs-count')).toHaveText('1 of 3');
  await expect(page.locator('.cs-target .text')).toContainText('Meeting at the Quokka cafe');
  await expect(page.getByRole('button', { name: 'Previous match' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(page.getByTestId('cs-count')).toHaveText('2 of 3');
  // calm empty state in chat
  await inChat.fill('zzzzzzzz');
  await expect(page.getByTestId('cs-count')).toHaveText('No results');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cs-pane')).toHaveCount(0);

  // --- nothing found: calm, no error ---
  await field(page).fill('qqqqzzzz');
  await expect(page.locator('.sr-calm')).toContainText('Nothing found');
  await expect(page.locator('.toast, [role=alert]')).toHaveCount(0);

  // --- the index survives a reload (persisted + re-opened with the account key) ---
  await page.reload();
  await expect(page.locator('.row')).toHaveCount(2);
  await field(page).fill('quokka');
  await expect(rows(page)).toHaveCount(4, { timeout: 30_000 });
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(dbs).toContain('chat-search');

  // --- nothing readable at rest in the real browser ---
  const rest = await atRestHasNoPlaintext(page, ['quokka', 'Quokka', 'QUOKKA', 'cafe', 'brown', 'Ёлка', 'елка', 'lunch', 'team']);
  expect(rest.records).toBeGreaterThan(1);

  // clearing restores the chat list
  await field(page).fill('');
  await expect(page.locator('.row')).toHaveCount(2);
  void ({} as User);
});
