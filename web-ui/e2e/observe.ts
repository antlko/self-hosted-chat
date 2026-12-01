import type { Page } from '@playwright/test';

/**
 * For states that are short-lived by design (a toast, the "Allow the microphone" line of a call screen that closes itself):
 * a polling `expect(...).toBeVisible()` can miss them when the machine is slow, a MutationObserver cannot. Install it BEFORE the
 * action; the returned function says how many separate times an element matching `selector` with exactly `text` showed up
 * (appearing, disappearing and appearing again counts twice), so "shown once" stays checkable.
 */
export async function watchText(page: Page, selector: string, text: string): Promise<() => Promise<number>> {
  const key = `__watch_${Math.random().toString(36).slice(2)}`;
  await page.evaluate(
    ([k, sel, txt]) => {
      const w = window as unknown as Record<string, number>;
      w[k] = 0;
      let present = false;
      const check = () => {
        const now = [...document.querySelectorAll(sel!)].some((e) => (e.textContent ?? '').trim() === txt);
        if (now && !present) w[k]!++;
        present = now;
      };
      new MutationObserver(check).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
      check();
    },
    [key, selector, text] as const,
  );
  return () => page.evaluate((k) => (window as unknown as Record<string, number>)[k] ?? 0, key);
}
