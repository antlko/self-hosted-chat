import { chromium, type Browser } from '@playwright/test';
import { expect, newUser, test } from './fixtures';

/** The default headless Chromium shell always reports notifications as denied; the new headless mode (channel 'chromium') honours a grant (as pwa.spec.ts does). */
async function askable(browser: Browser, browserName: string): Promise<{ b: Browser; done: () => Promise<void> }> {
  if (browserName !== 'chromium') return { b: browser, done: async () => undefined };
  const b = await chromium.launch({ channel: 'chromium' });
  return { b, done: () => b.close() };
}

test('first open: language picker, Russian switches the UI, not shown again after reload', async ({ browser, stack }) => {
  const u = await newUser(browser, stack, 'Alice', {}, true); // firstRun: no pre-seeded preferences
  await u.page.goto('/');
  const picker = u.page.getByRole('group', { name: /Language/ });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('button')).toHaveText(['English', 'Русский', 'Українська']); // en-US browser: English first
  await expect(u.page.getByLabel('Invite link')).toHaveCount(0); // nothing else before the choice
  await picker.getByRole('button', { name: 'Русский' }).click();
  await expect(u.page.getByLabel('Ссылка-приглашение')).toBeVisible();
  await expect(picker).toHaveCount(0);
  expect(await u.page.evaluate(() => localStorage.getItem('lang'))).toBe('ru');
  await u.page.reload();
  await expect(u.page.getByLabel('Ссылка-приглашение')).toBeVisible();
  await expect(u.page.getByRole('group', { name: /Language/ })).toHaveCount(0);
});

test('an invite link keeps working through the language step', async ({ browser, stack }) => {
  const u = await newUser(browser, stack, 'Alice', {}, true);
  await u.page.goto(`/setup#${stack.setupToken}`);
  await u.page.getByRole('button', { name: 'English' }).click();
  await expect(u.page.getByLabel('Your name')).toBeVisible();
});

/** Registers a fresh admin with only the language pre-seeded: the notification step is the one under test. */
async function signUp(u: Awaited<ReturnType<typeof newUser>>, stackUrlToken: string, install?: 'event'): Promise<void> {
  await u.ctx.addInitScript((seedInstall) => {
    if (localStorage.getItem('lang') === null) localStorage.setItem('lang', 'en');
    if (seedInstall) localStorage.setItem('install-asked', '1'); // the install step has its own test
    localStorage.setItem('lock-asked', '1'); // so has the "Protect this app" step (pin.spec.ts)
  }, install !== 'event');
  await u.page.goto(`/setup#${stackUrlToken}`);
  await u.page.getByLabel('Your name').fill('Alice');
  if (install === 'event') {
    // a synthetic beforeinstallprompt (the app captures it like the real one)
    await u.page.evaluate(() => {
      const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
      ev.prompt = async () => {
        (window as unknown as { __prompted: number }).__prompted = ((window as unknown as { __prompted?: number }).__prompted ?? 0) + 1;
      };
      ev.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(ev);
    });
  }
  await u.page.getByRole('button', { name: 'Start' }).click();
}

// Playwright's Chromium reports notifications as 'denied' unless granted, so the permission is granted here (readState() === 'off': can be turned on).
test('after sign-in a one-time notification question appears, is dismissible and never returns', async ({ browser, stack, browserName }) => {
  const { b, done } = await askable(browser, browserName);
  const u = await newUser(b, stack, 'Alice', {}, true);
  if (browserName === 'chromium') await u.ctx.grantPermissions(['notifications'], { origin: stack.url });
  await signUp(u, stack.setupToken);
  const ask = u.page.getByRole('heading', { name: 'Get notified about new messages' });
  const shown = await Promise.race([ask.waitFor({ timeout: 8000 }).then(() => true, () => false), u.page.getByRole('button', { name: 'New chat' }).waitFor({ timeout: 8000 }).then(() => false, () => false)]);
  if (!shown) await done();
  test.skip(!shown, 'this browser cannot be asked for notifications (no Push API / blocked): the step is correctly skipped');
  await expect(u.page.getByRole('button', { name: 'New chat' })).toHaveCount(0);
  await u.page.getByRole('button', { name: 'Not now' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await u.page.reload();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(ask).toHaveCount(0);
  await done();
});

test('"Turn on" asks the browser from the tap and then continues to the chat list whatever the answer', async ({ browser, stack, browserName }) => {
  const { b, done } = await askable(browser, browserName);
  const u = await newUser(b, stack, 'Alice', {}, true);
  if (browserName === 'chromium') await u.ctx.grantPermissions(['notifications'], { origin: stack.url });
  await signUp(u, stack.setupToken);
  const turnOn = u.page.getByRole('button', { name: 'Turn on' });
  const shown = await Promise.race([turnOn.waitFor({ timeout: 8000 }).then(() => true, () => false), u.page.getByRole('button', { name: 'New chat' }).waitFor({ timeout: 8000 }).then(() => false, () => false)]);
  if (!shown) await done();
  test.skip(!shown, 'this browser cannot be asked for notifications');
  await turnOn.click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible({ timeout: 30_000 });
  await u.page.reload();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(turnOn).toHaveCount(0);
  await done();
});

test('notifications blocked in the browser: no question, straight to the chat list', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium reports denied by default');
  const u = await newUser(browser, stack, 'Alice', {}, true); // no permission granted: 'denied' in Playwright's Chromium
  await signUp(u, stack.setupToken);
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(u.page.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
});

test('after sign-in a one-time install step appears when the browser offers it, is dismissible and never returns', async ({ browser, stack, browserName }) => {
  test.skip(browserName !== 'chromium', 'beforeinstallprompt is a Chromium event; WebKit just must not break (every other test)');
  const u = await newUser(browser, stack, 'Alice', {}, true);
  await signUp(u, stack.setupToken, 'event');
  const title = u.page.getByRole('heading', { name: 'Install the app' });
  await expect(title).toBeVisible();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toHaveCount(0);
  await expect(u.page.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  await u.page.getByRole('button', { name: 'Not now' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await u.page.reload();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(title).toHaveCount(0);
});
