/**
 * Checklists, polls and article edits, initial-bundle part (a few lines): forwards `stored` batches that contain a card or card-event row to the lazy sync module,
 * keeps the state in step with chat deletion and sign-out. Everything else (model, store, sync) is lazy.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import type { StoredBatch } from '../../engine';

const KINDS = new Set(['todo', 'poll', 'article', 'todo_op', 'vote', 'article_op']);
const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready' || hooked.has(engine)) return;
  hooked.add(engine);
  engine.subscribe((type, p) => {
    if (type === 'chatDeleted') void import('./instance').then((m) => m.cards.forget((p as { chatId: string }).chatId)).catch(() => undefined);
    else if (type === 'stored' && (p as StoredBatch).messages.some((m) => KINDS.has(m.kind))) void import('./sync').then((m) => m.applyBatch((p as StoredBatch).chatId, (p as StoredBatch).messages)).catch(() => undefined);
  });
  engine.onWipe(() => import('./instance').then((m) => m.cards.dropAll()));
});
