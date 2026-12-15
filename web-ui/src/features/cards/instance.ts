import { engine } from '../../app/state';
import { onLock } from '../../app/lockCleanup';
import { CardStore, FEATURE } from './store';

/** The app's store: sealed with the account key through the engine's public facade. Registered for "lock now" on first load. */
export const cards = new CardStore({
  seal: (label, plain) => engine.sealForFeature(FEATURE, label, plain),
  open: (label, blob) => engine.openForFeature(FEATURE, label, blob),
});
onLock(() => cards.clearMemory());
