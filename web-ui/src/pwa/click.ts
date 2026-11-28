/** The service worker posts {type:'notification-click', t:'m'|'c'} to an open window after the user taps a notification. */
export interface ClickDeps {
  /** A full-screen layer (incoming-call screen, viewer) is open. */
  overlayOpen(): boolean;
  navigate(to: string): void;
}

export function isClickMessage(d: unknown): d is { type: 'notification-click'; t: 'm' | 'c' } {
  return !!d && typeof d === 'object' && (d as { type?: unknown }).type === 'notification-click';
}

/**
 * Message tap: show the chat list. Call tap: the incoming-call screen is an overlay that the call runtime opens by itself while a ring
 * is active, so leave it untouched; with no ring (it ended or was never received) land on the chat list.
 */
export function handleNotificationClick(d: unknown, deps: ClickDeps): boolean {
  if (!isClickMessage(d)) return false;
  if (d.t === 'c' && deps.overlayOpen()) return true;
  deps.navigate('/');
  return true;
}

export function installClickHandler(deps: ClickDeps): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => void handleNotificationClick((e as MessageEvent).data, deps));
}
