import { applyUpdate, updateReady } from '../../pwa/register';
import { nt } from './strings';

/** Calm bar under the list header while a new version waits. */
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
