/**
 * Colour themes, initial-bundle part (a few lines + colors.css): loads the sealed local preferences once the app is ready (and again after an
 * unlock), forgets a deleted chat and drops everything on sign-out / erase. Everything else (store, pickers, avatar renderer) is lazy.
 */
import { effect } from '@preact/signals';
import { boot, engine } from '../../app/state';
import './colors.css';

const hooked = new WeakSet<object>();
effect(() => {
  if (boot.value !== 'ready') return;
  void import('./instance').then((m) => m.colors.load()).catch(() => undefined);
  if (hooked.has(engine)) return;
  hooked.add(engine);
  engine.subscribe((type, p) => {
    if (type === 'chatDeleted') void import('./instance').then((m) => m.colors.forget((p as { chatId: string }).chatId)).catch(() => undefined);
  });
  engine.onWipe(() => import('./instance').then((m) => m.colors.dropAll()));
});
