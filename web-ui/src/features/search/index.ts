/** Stage S6 entry: registers the search UI in the shared slots and wires the index lifecycle to the app state. */
import { effect } from '@preact/signals';
import { boot, engine, tabState } from '../../app/state';
import { deleteIdbIndex } from '../../search/storage';
import { headerActions, listHeaderExtras } from '../../ui/extensions';
import { ChatSearchButton } from './ChatSearch';
import { GlobalSearchField } from './GlobalSearch';
import { getService, serviceIfLoaded } from './state';
import { setSearchStarter } from './wake';
import { installWipe } from './wipe';
import './search.css';

listHeaderExtras.register('search', 10, GlobalSearchField);
headerActions.register('search', 50, ChatSearchButton);

let startTimer: ReturnType<typeof setTimeout> | undefined;
let idleHandle: number | undefined;
let wanted = false;

type Ric = (cb: () => void, o?: { timeout: number }) => number;
const ric = (): Ric | undefined => (globalThis as { requestIdleCallback?: Ric }).requestIdleCallback;

const cancelStart = (): void => {
  clearTimeout(startTimer);
  if (idleHandle !== undefined) (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback?.(idleHandle);
  idleHandle = undefined;
};

const startNow = (): void => {
  cancelStart();
  void getService().then((s) => s.start()).catch(() => undefined);
};

const patchWipe = (): void => {
  installWipe(engine, { service: serviceIfLoaded, deleteDb: deleteIdbIndex, before: cancelStart });
};

// the index opens on the first search focus / open, or on its own once the app has been up a while and the CPU is idle (a weak phone is
// busy with the first paint and the initial sync; an index nobody asked for yet must not compete with them)
setSearchStarter(() => {
  if (wanted) startNow();
});

effect(() => {
  const b = boot.value;
  const tab = tabState.value;
  if (b === 'ready') patchWipe(); // logout must erase the index whatever the tab role is
  cancelStart();
  if (b === 'ready' && tab === 'active') {
    wanted = true;
    startTimer = setTimeout(() => {
      const r = ric();
      if (r) idleHandle = r(startNow, { timeout: 15000 });
      else startNow();
    }, 5000);
  } else {
    wanted = false;
    const s = serviceIfLoaded();
    const st = s?.state.peek();
    if (s && (st === 'ready' || st === 'starting')) void s.lock(); // 'starting' too: the index key must not stay alive behind a lock
  }
});

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void serviceIfLoaded()?.flushNow();
  });
}
