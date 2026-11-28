/**
 * Stage S8 entry: starts the PWA plumbing and registers the notification, install and update UI in the shared slots.
 * Logout (engine.logoutAndWipe -> onWipe hook) first removes the push subscription, bounded to a few seconds.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import { initPwa } from '../../pwa';
import { pushLogoutCleanup, syncSubscription } from '../../pwa/push';
import { listHeaderExtras } from '../../ui/extensions';
import { settingsItems } from '../settings/slots';
import { InstallRow } from './InstallRow';
import { NotificationsRow } from './NotificationsRow';
import { UpdateBar } from './UpdateBar';
import './notifications.css';

settingsItems.register('notifications', 30, NotificationsRow);
settingsItems.register('install', 40, InstallRow);
listHeaderExtras.register('update', 5, UpdateBar);
initPwa();

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready') return;
  void syncSubscription();
  if (hooked.has(engine)) return;
  hooked.add(engine);
  engine.onWipe(() => pushLogoutCleanup()); // runs inside logoutAndWipe(), before the server session is closed
});
