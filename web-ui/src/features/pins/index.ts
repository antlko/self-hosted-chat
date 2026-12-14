/**
 * Pinned messages, initial-bundle part (a few lines): keeps the pin state in step with chat deletion and sign-out, and forwards `stored`
 * batches that contain a `pin` row to the lazy sync module. Everything else (model, store, sync) is lazy.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import type { StoredBatch } from '../../engine';

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready' || hooked.has(engine)) return;
  hooked.add(engine);
  engine.subscribe((type, p) => {
    // a chat erased on this device takes its pins along; sign-out / erase drops the database
    if (type === 'chatDeleted') void import('./instance').then((m) => m.pins.forget((p as { chatId: string }).chatId)).catch(() => undefined);
    else if (type === 'stored' && (p as StoredBatch).messages.some((m) => m.kind === 'pin')) void import('./sync').then((m) => m.applyBatch((p as StoredBatch).chatId, (p as StoredBatch).messages)).catch(() => undefined);
  });
  engine.onWipe(() => import('./instance').then((m) => m.pins.dropAll()));
});
