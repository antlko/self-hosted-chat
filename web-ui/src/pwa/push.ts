/**
 * Web Push client. Opt-in: permission is requested ONLY from enablePush(), which must be called straight from a user tap.
 * Graceful degradation: when the push service is unreachable (censored networks) subscribe() hangs or throws and the state ends
 * in 'unavailable'; nothing else in the app depends on it.
 */
import { isIOS, isStandalone, withTimeout } from './env';

export type PushState = 'unsupported' | 'ios-install' | 'blocked' | 'off' | 'on' | 'unavailable';

/** The server (key/PUT) failed, not the browser's push service. */
export class PushServerError extends Error {}

export const SUBSCRIBE_TIMEOUT_MS = 15_000;

const hasSW = (): boolean => typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
const hasPush = (): boolean => typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window;

export function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new PushServerError('network');
  }
  if (!res.ok) throw new PushServerError(String(res.status));
  return res;
}

async function registration(ms = 4000): Promise<ServiceWorkerRegistration | null> {
  try {
    return (await navigator.serviceWorker.getRegistration()) ?? (await withTimeout(navigator.serviceWorker.ready, ms));
  } catch {
    return null;
  }
}

/** Current state, without prompting. */
export async function readState(): Promise<PushState> {
  if (!hasSW()) return isIOS() && !isStandalone() ? 'ios-install' : 'unsupported';
  if (isIOS() && !isStandalone()) return 'ios-install'; // iOS exposes Web Push only to Home Screen apps (16.4+)
  if (!hasPush()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  const reg = await registration();
  if (!reg) return 'unsupported';
  try {
    return (await reg.pushManager.getSubscription()) ? 'on' : 'off';
  } catch {
    return 'unavailable';
  }
}

/** Call synchronously from a click handler: the permission prompt needs the user gesture. */
export async function enablePush(): Promise<PushState> {
  const perm = await Notification.requestPermission(); // first await: keeps the gesture
  if (perm === 'denied') return 'blocked';
  if (perm !== 'granted') return 'off';
  let reg: ServiceWorkerRegistration | null;
  let sub: PushSubscription | undefined;
  try {
    reg = await registration(8000);
    if (!reg) return 'unavailable';
    const { key } = (await (await call('GET', '/api/push/key')).json()) as { key: string };
    sub = await withTimeout(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) }), SUBSCRIBE_TIMEOUT_MS);
    await call('PUT', '/api/push', sub.toJSON());
    return 'on';
  } catch (e) {
    if (sub) await sub.unsubscribe().catch(() => false);
    if (e instanceof PushServerError) throw e;
    return 'unavailable'; // push service unreachable / blocked / timed out
  }
}

export async function disablePush(): Promise<PushState> {
  const reg = await registration(2000);
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  await sub?.unsubscribe().catch(() => false);
  await call('DELETE', '/api/push').catch(() => undefined);
  return 'off';
}

/** Keeps the server row in step with the browser (endpoint rotation, re-login). Best effort, once per page load. */
export async function syncSubscription(): Promise<void> {
  if ((await readState()) !== 'on') return;
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await call('PUT', '/api/push', sub.toJSON()).catch(() => undefined);
}

/**
 * Logout: the server row and the browser subscription go away. Bounded, never blocks the logout. The PushManager is touched only when
 * notifications were granted (no subscription can exist otherwise; some engines misbehave when it is queried without push support);
 * the server row is deleted in every case.
 */
export async function pushLogoutCleanup(): Promise<void> {
  if (!hasSW()) return;
  try {
    const granted = hasPush() && Notification.permission === 'granted';
    await withTimeout(granted ? disablePush() : call('DELETE', '/api/push').then(() => 'off' as PushState), 3000);
  } catch {
    /* ignore */
  }
}
