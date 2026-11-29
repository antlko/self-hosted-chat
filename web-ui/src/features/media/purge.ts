/** A message was deleted (for me / for everyone, mine or received): forget its decrypted attachments (object URLs, decoded voice). */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import { purgeMedia } from '../../media/cache';

let bound: unknown;
let off: (() => void) | undefined;
effect(() => {
  if (boot.value !== 'ready' || bound === engine) return;
  bound = engine;
  off?.();
  off = engine.subscribe((type, p) => {
    if (type === 'deleted' || type === 'chatDeleted') for (const id of (p as { mediaIds: string[] }).mediaIds) purgeMedia(id);
  });
});
