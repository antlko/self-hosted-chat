import { createInvite, expect, joinViaLink, newUser, openSettingsFromMenu, send, setupAdmin, test } from './fixtures';

test('7a. a plain member invites through the group info; the newcomer joins and everybody talks', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  const c = await newUser(browser, stack, 'Carol');
  await setupAdmin(a, stack);
  const link = await createInvite(a, 'group', 'Team');
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();

  // Bob is not the admin: Add people is there, Remove is not
  await b.page.locator('.who').click();
  await expect(b.page.locator('.member', { hasText: 'Alice' })).toBeVisible();
  await expect(b.page.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await b.page.getByRole('button', { name: 'Add people' }).click();
  const bLink = await b.page.locator('[data-link]').getAttribute('data-link');
  expect(bLink).toBeTruthy();
  expect(bLink).not.toBe(link);
  await b.page.getByRole('button', { name: 'Done' }).click();

  // Bob's link shows up under his own Settings -> Active invite links, with the group title
  await openSettingsFromMenu(b.page);
  await expect(b.page.locator('.link-row', { hasText: 'Team' })).toBeVisible();

  await joinViaLink(c, bLink!);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await send(c, 'hi from Carol');
  await expect(a.page.locator('.msg .text', { hasText: 'hi from Carol' })).toBeVisible({ timeout: 20_000 });
  await send(a, 'welcome Carol');
  await expect(c.page.locator('.msg .text', { hasText: 'welcome Carol' })).toBeVisible({ timeout: 20_000 });
  // Alice is the only one who can remove people
  await a.page.locator('.who').click();
  await expect(a.page.locator('.member', { hasText: 'Carol' }).getByRole('button', { name: 'Remove' })).toBeVisible();
});

test('7b. a registered user joins with a pasted link; a bad link shows the standard texts', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  const d = await newUser(browser, stack, 'Dave');
  await setupAdmin(a, stack);
  const first = await createInvite(a); // a direct chat with Dave so that he has an account
  await joinViaLink(d, first);
  await expect(d.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.goto('/');
  const club = await createInvite(a, 'group', 'Club');

  await d.page.goto('/');
  await d.page.getByRole('button', { name: 'New chat' }).first().click();
  await d.page.getByRole('button', { name: 'Join with a link or code' }).click();
  const field = d.page.getByLabel('Paste the link or code you received');
  // junk and a setup link: the normal "not an invite" text, nothing happens
  await field.fill('hello there');
  await d.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByRole('alert')).toHaveText('This is not an invite link');
  await field.fill(`${new URL(club).origin}/setup#${'A'.repeat(64)}`);
  await d.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByRole('alert')).toHaveText('This is not an invite link');
  // a well-formed code nobody issued: the usual invite error, we stay on the screen
  await field.fill('A'.repeat(64));
  await d.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByText('This invite is expired or already used')).toBeVisible();
  await expect(field).toBeVisible();
  // the real link lands in the chat
  await field.fill(club);
  await d.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
  await expect(d.page.locator('.who')).toContainText('Club');
  await send(d, 'hello Club');
  await expect(a.page.locator('.msg .text', { hasText: 'hello Club' })).toBeVisible({ timeout: 20_000 });
  // the same link again: already a member -> the usual invite error text, still in the chat app
  await d.page.goto('/');
  await d.page.getByRole('button', { name: 'New chat' }).first().click();
  await d.page.getByRole('button', { name: 'Join with a link or code' }).click();
  await d.page.getByLabel('Paste the link or code you received').fill(club);
  await d.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByText('This invite is expired or already used')).toBeVisible();
});

test('7c. an invite link opened by a registered user asks first: nothing is joined before Join, Cancel and reload leave it alone', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  const d = await newUser(browser, stack, 'Dave');
  await setupAdmin(a, stack);
  const first = await createInvite(a); // a direct chat with Dave so that he has an account
  await joinViaLink(d, first);
  await expect(d.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.goto('/');
  const club = await createInvite(a, 'group', 'Club');
  const url = new URL(club);
  const joins: string[] = [];
  d.page.on('request', (r) => r.method() === 'POST' && /\/api\/invites\/[^/]+\/join/.test(r.url()) && joins.push(r.url()));

  // the link opens a small question, the address bar loses the secret, nothing is joined
  await d.page.goto(`${url.pathname}${url.hash}`);
  const dlg = d.page.getByRole('dialog', { name: 'Join this group?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(new URL(d.page.url()).hash).toBe('');
  await d.page.waitForTimeout(500);
  expect(joins).toEqual([]);
  // Cancel: back to the chat list, still not joined
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
  expect(joins).toEqual([]);
  await expect(d.page.locator('.who')).toHaveCount(0);

  // Escape is Cancel too; a reload with the fragment-less address does not ask again
  await d.page.goto(`${url.pathname}${url.hash}`);
  await expect(dlg).toBeVisible();
  await d.page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await d.page.reload();
  await expect(d.page.getByRole('button', { name: 'New chat' }).first()).toBeVisible();
  await expect(d.page.getByRole('dialog')).toHaveCount(0);
  expect(joins).toEqual([]);

  // Join: only now the request is made and the group opens
  await d.page.goto(`${url.pathname}${url.hash}`);
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(d.page.getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
  await expect(d.page.locator('.who')).toContainText('Club');
  expect(joins).toHaveLength(1);
  await d.page.reload();
  await expect(d.page.getByRole('dialog')).toHaveCount(0);
});
