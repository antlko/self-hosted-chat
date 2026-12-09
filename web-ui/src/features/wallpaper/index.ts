/**
 * Chat background, initial-bundle part (a few lines): keeps the wallpapers in step with chat deletion and sign-out, and forwards `stored`
 * batches that contain a shared `wallpaper` row to the lazy sync module.
 * Everything else (store, layer, picker) is lazy and only loads when a chat is opened.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import type { StoredBatch } from '../../engine';

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready' || hooked.has(engine)) return;
  hooked.add(engine);
  // a chat erased on this device takes its wallpaper along; sign-out / erase drops the database
  engine.subscribe((type, p) => {
    if (type === 'chatDeleted') void import('./instance').then((m) => m.wallpapers.forget((p as { chatId: string }).chatId)).catch(() => undefined);
    // a shared `wallpaper` row (ADR-007): the reducer, store and sync stay lazy
    else if (type === 'stored' && (p as StoredBatch).messages.some((m) => m.kind === 'wallpaper')) void import('./sync').then((m) => m.applyBatch((p as StoredBatch).chatId, (p as StoredBatch).messages)).catch(() => undefined);
  });
  engine.onWipe(() => import('./instance').then((m) => m.wallpapers.dropAll()));
});
