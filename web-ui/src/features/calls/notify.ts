/**
 * The "Incoming call" notification of the page side. The push shows one while the app is closed (service worker); here the page
 * (a) closes it as soon as the ring is over and on boot when no ring is active, so it never outlives the call, and (b) shows the same
 * generic notification itself when a ring starts in a hidden page (no push arrives while the socket is still open).
 * Same tag and wording as the push (sw/text.ts): no names, no content.
 */
import { lang } from '../../i18n';
import { closeCallNotifications, type RegistrationLike } from '../../sw/callnotif';
import { pickLang, plan } from '../../sw/text';

async function registration(): Promise<RegistrationLike | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
    return ((await navigator.serviceWorker.getRegistration()) as unknown as RegistrationLike | undefined) ?? null;
  } catch {
    return null;
  }
}

// show and close run in the order they were asked for: a boot sweep must not close the notification of a ring that started right after it
let ops: Promise<unknown> = Promise.resolve();
const enqueue = (f: () => Promise<void>): Promise<void> => {
  const p = ops.then(f).catch(() => undefined);
  ops = p;
  return p;
};

/** Closes every call notification of this origin. Never throws. */
export function closeRingNotifications(): Promise<void> {
  return enqueue(async () => {
    const r = await registration();
    if (r) await closeCallNotifications(r);
  });
}

/** Shows the generic call notification (tag chat-c, requireInteraction, renotify). No permission or no worker: nothing happens. */
export function showRingNotification(): Promise<void> {
  return enqueue(async () => {
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') return;
    const r = await registration();
    if (!r) return;
    const p = plan('c', pickLang(lang.peek(), typeof navigator === 'undefined' ? undefined : navigator.language));
    await r.showNotification(p.title, { ...p.options, data: { ...p.options.data, at: Date.now() } });
  });
}
