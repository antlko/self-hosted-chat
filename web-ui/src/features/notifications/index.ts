/**
 * Stage S8 entry: starts the PWA plumbing and registers the notification, install and update UI in the shared slots.
 * Logout (engine.logoutAndWipe -> onWipe hook) first removes the push subscription, bounded to a few seconds.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import { initPwa } from '../../pwa';
import { registerBusy } from '../../pwa/busy';
import { enablePush, pushLogoutCleanup, syncSubscription } from '../../pwa/push';
import { pushRestored, takePushRestore } from '../../pwa/register';
import { listHeaderExtras } from '../../ui/extensions';
import { settingsItems } from '../settings/slots';
import { InstallRow } from './InstallRow';
import { NotificationsRow } from './NotificationsRow';
import { overlays } from '../../ui/overlays';
import { sendViews } from '../../media/sendstate';
import { UpdateBar, watchUpdate } from './UpdateBar';
import './notifications.css';

settingsItems.register('notifications', 30, NotificationsRow);
settingsItems.register('install', 40, InstallRow);
listHeaderExtras.register('update', 5, UpdateBar);
initPwa();
// first run / sign-in / restore / move flows keep unsaved input: a silent update waits for them
registerBusy(() => boot.peek() === 'onboarding' || boot.peek() === 'busy');
// nor an upload in flight or an open layer (viewer, picker, the update card itself)
registerBusy(() => sendViews.peek().length > 0 || overlays.peek().length > 0);
watchUpdate();

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready') return;
  // a hard reset of the worker (pwa/register.ts hardReset) dropped the push subscription with the registration: make it again
  // (kept until it works, at most two starts; a failure is silent: the Settings row reads the true state from the browser)
  if (takePushRestore()) {
    void enablePush().then(
      (st) => (st === 'on' ? pushRestored() : syncSubscription()),
      () => syncSubscription(),
    );
  } else void syncSubscription();
  if (hooked.has(engine)) return;
  hooked.add(engine);
  engine.onWipe(() => pushLogoutCleanup()); // runs inside logoutAndWipe(), before the server session is closed
});
