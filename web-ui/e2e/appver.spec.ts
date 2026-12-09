import { type Page } from '@playwright/test';
import { expect, pair, shot, test } from './fixtures';

const SHOTS = '/private/tmp/claude-501/s/918083657173/scratchpad/shots-ver';
const info = (p: Page) => p.getByTestId('info-app');

/** ADR-011: a contact's app version (sealed profile field `app` + `b`) is shown at the bottom of the chat info screen. */
test('the info screen shows the version of the contact\'s build; a contact that never announced one reads "unknown (older app)"', async ({ browser, stack }, testInfo) => {
  test.setTimeout(150_000);
  const { a } = await pair(browser, stack);
  const ver = (await (await a.page.request.get('/version.json')).json()) as { build: string };
  const build8 = ver.build.slice(0, 8);
  const mobile = testInfo.project.name.startsWith('mobile');

  // Bob's client announces its build with its profile (sent when the chat is made / on his first hello).
  const expected = new RegExp(`^App version: (dev|v[0-9A-Za-z.+-]+) \\(${build8}\\)$`);
  const open = async (): Promise<void> => {
    await expect(a.page.locator('.info-head').or(a.page.locator('.who')).first()).toBeVisible(); // after a reload the info route may still be open
    if (!(await a.page.locator('.info-head').isVisible())) await a.page.locator('.who').click();
    await expect(a.page.locator('.info-head h3')).toHaveText('Bob');
  };
  await open();
  await expect(info(a.page)).toHaveText(expected, { timeout: 30_000 });

  for (const scheme of ['light', 'dark'] as const) {
    await a.page.emulateMedia({ colorScheme: scheme });
    await shot(a.page, `${SHOTS}/info-${scheme}-${mobile ? 'phone' : 'desktop'}-known.png`);
  }
  await a.page.emulateMedia({ colorScheme: 'light' });

  // Simulate an older client: drop the version fields from Alice's stored contact record for Bob (plain fields), reload.
  await a.page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const r = indexedDB.open('chat');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction('contacts', 'readwrite');
          const st = tx.objectStore('contacts');
          const all = st.getAll();
          all.onsuccess = () => {
            for (const c of all.result as Record<string, unknown>[]) {
              delete c.app;
              delete c.appBuild;
              delete c.appAt;
              st.put(c);
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await a.page.reload();
  await open();
  await expect(info(a.page)).toHaveText('App version: unknown (older app)');
  for (const scheme of ['light', 'dark'] as const) {
    await a.page.emulateMedia({ colorScheme: scheme });
    await shot(a.page, `${SHOTS}/info-${scheme}-${mobile ? 'phone' : 'desktop'}-unknown.png`);
  }
});
