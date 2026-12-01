import type { Page } from '@playwright/test';

/**
 * The browser refuses the microphone ("permission denied"). The override goes on the PROTOTYPE as well as on the instance, exactly like the
 * synthetic stream it replaces (e2e/syntheticMedia.ts): WebKit may collect the JS wrapper of `navigator.mediaDevices` and create a new one,
 * and an override that only lives on the old wrapper silently turns back into the synthetic stream. Registered as an init script too, so a
 * reload of the page keeps the refusal.
 */
export async function denyMicrophone(page: Page): Promise<void> {
  const deny = () => {
    const md = navigator.mediaDevices;
    const reject = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    for (const target of [Object.getPrototypeOf(md) as object, md]) Object.defineProperty(target, 'getUserMedia', { value: reject, writable: true, configurable: true });
  };
  await page.addInitScript(deny);
  await page.evaluate(deny);
}
