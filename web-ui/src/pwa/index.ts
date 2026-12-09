/** Page-side PWA wiring: service worker, install prompt, unread badge/title, SW language. */
import { effect } from '@preact/signals';
import { chats } from '../app/state';
import { lang } from '../i18n';
import { createAttention, totalUnread } from './badge';
import { initInstall } from './install';
import { cleanupBustQuery, registerSW, watchAnnouncedBuild } from './register';
import { kvSet } from '../sw/kv';
import { navigate } from '../app/router';
import { overlays } from '../ui/overlays';
import { installClickHandler } from './click';

let started = false;

export function initPwa(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  cleanupBustQuery();
  initInstall();
  watchAnnouncedBuild();
  void registerSW();
  installClickHandler({ overlayOpen: () => overlays.peek().length > 0, navigate: (to) => navigate(to) });

  // the service worker cannot read localStorage: mirror the UI language into IndexedDB for notification text
  effect(() => {
    void kvSet('lang', lang.value);
  });

  const attention = createAttention(document, navigator as unknown as Parameters<typeof createAttention>[1]);
  effect(() => attention.update(totalUnread(chats.value)));
  document.addEventListener('visibilitychange', () => attention.visibilityChanged());
}
