/** Stage S6 entry: registers the search UI in the shared slots and wires the index lifecycle to the app state. */
import { effect } from '@preact/signals';
import { boot, engine, tabState } from '../../app/state';
import { deleteIdbIndex } from '../../search/storage';
import { headerActions, listHeaderExtras } from '../../ui/extensions';
import { ChatSearchButton } from './ChatSearch';
import { GlobalSearchField } from './GlobalSearch';
import { getService, serviceIfLoaded } from './state';
import { installWipe } from './wipe';
import './search.css';

listHeaderExtras.register('search', 10, GlobalSearchField);
headerActions.register('search', 50, ChatSearchButton);

let startTimer: ReturnType<typeof setTimeout> | undefined;

const patchWipe = (): void => {
  installWipe(engine, { service: serviceIfLoaded, deleteDb: deleteIdbIndex, before: () => clearTimeout(startTimer) });
};

effect(() => {
  const b = boot.value;
  const tab = tabState.value;
  if (b === 'ready') patchWipe(); // logout must erase the index whatever the tab role is
  if (b === 'ready' && tab === 'active') {
    clearTimeout(startTimer);
    // let the first paint and the initial sync breathe before the index opens
    startTimer = setTimeout(() => void getService().then((s) => s.start()).catch(() => undefined), 1200);
  } else {
    clearTimeout(startTimer);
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
