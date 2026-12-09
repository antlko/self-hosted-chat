import { effect } from '@preact/signals';
import { applyUpdate, updateReady } from '../../pwa/register';
import { nt } from './strings';

/** Calm bar under the list header while a new version waits (the fallback when the "Update and reload" card is dismissed). */
export function UpdateBar() {
  if (!updateReady.value) return null;
  return (
    <div class="netbar update-bar" role="status">
      {nt('update')}{' '}
      <button type="button" class="btn text small" onClick={applyUpdate}>
        {nt('updateBtn')}
      </button>
    </div>
  );
}

/** The "Update and reload / Later" card lives in a lazy chunk, loaded only once a version actually waits. */
export function watchUpdate(): void {
  effect(() => {
    if (updateReady.value) void import('./UpdateDialog').then((m) => m.promptLoop());
  });
}
