/**
 * The "Incoming call" notification must not outlive the ring. The page closes it when the ring ends (features/calls/notify.ts);
 * this is the service worker's own safety net: it closes it about 45 s after showing it (a newer call replaces it by tag anyway).
 * The timer is best effort (a worker may be stopped by the browser at any time): the page also closes it on boot and when the ring ends.
 * Each notification is stamped (`data.at`) so an old timer never closes the notification of a newer call.
 */
import type { NotifPlan } from './text';

export const CALL_NOTIF_TTL_MS = 45_000;
export const CALL_TAG = 'chat-c';

interface NotifLike {
  close(): void;
  data?: unknown;
}
export interface RegistrationLike {
  showNotification(title: string, o?: Record<string, unknown>): Promise<void>;
  getNotifications(o?: { tag?: string }): Promise<NotifLike[]>;
}

const atOf = (n: NotifLike): number | undefined => {
  const a = (n.data as { at?: unknown } | undefined)?.at;
  return typeof a === 'number' ? a : undefined;
};

/** Closes the call notifications (only the one stamped `only`, when given). Never throws. */
export async function closeCallNotifications(reg: RegistrationLike, only?: number): Promise<void> {
  try {
    for (const n of await reg.getNotifications({ tag: CALL_TAG })) if (only === undefined || atOf(n) === only) n.close();
  } catch {
    /* unsupported or the worker is going away: the page closes it later */
  }
}

/**
 * Shows a planned notification. A call notification is stamped and closed after 45 s
 * (the returned promise resolves then: pass it to `waitUntil`, which keeps the worker alive for it).
 */
export async function showPlanned(reg: RegistrationLike, p: NotifPlan, now: () => number, wait: (ms: number) => Promise<void>): Promise<void> {
  if (p.options.data.t !== 'c') {
    await reg.showNotification(p.title, p.options);
    return;
  }
  const at = now();
  await reg.showNotification(p.title, { ...p.options, data: { ...p.options.data, at } });
  await wait(CALL_NOTIF_TTL_MS);
  await closeCallNotifications(reg, at); // a newer call (renotify, same tag) carries another stamp and stays
}
