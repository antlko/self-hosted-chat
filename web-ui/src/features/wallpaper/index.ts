/**
 * Chat background, initial-bundle part (a few lines): keeps the device-local wallpapers in step with chat deletion and sign-out.
 * Everything else (store, layer, picker) is lazy and only loads when a chat is opened.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready' || hooked.has(engine)) return;
  hooked.add(engine);
  // a chat erased on this device takes its wallpaper along; sign-out / erase drops the database
  engine.subscribe((type, p) => {
    if (type === 'chatDeleted') void import('./instance').then((m) => m.wallpapers.forget((p as { chatId: string }).chatId)).catch(() => undefined);
  });
  engine.onWipe(() => import('./instance').then((m) => m.wallpapers.dropAll()));
});
