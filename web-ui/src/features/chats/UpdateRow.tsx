import { useEffect, useRef, useState } from 'preact/hooks';
import { serverBuild } from '../../api/serverBuild';
import { applyUpdate, checkNow, updateReady, updateStale } from '../../pwa/register';
import { APP_BUILD, APP_VERSION, versionLabel } from '../../pwa/version';
import { IconRefresh } from '../../ui/Icons';
import { us } from './updateStrings';

type State = 'idle' | 'checking' | 'current' | 'found' | 'offline' | 'call' | 'guarded';

/**
 * Menu entry "Check for updates" with its result inline. The check asks the server directly (uncached /version.json) and the
 * browser for a new worker (pwa/register.ts checkNow); an update found here is applied by tapping the same item, over any busy
 * probe except an active call. When the worker cannot reach the new build (stale cache in front of the server) the same tap does
 * the hard reset.
 */
export function UpdateRow() {
  const [st, setSt] = useState<State>(updateReady.peek() || updateStale.peek() ? 'found' : 'idle');
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

  // the live connection said the server has another build: visible even when /version.json is unreachable
  const ann = serverBuild.value;
  const older = !!ann && APP_BUILD !== 'dev' && ann !== APP_BUILD && (st === 'idle' || st === 'current' || st === 'offline' || st === 'found');

  const run = async (): Promise<void> => {
    if (st === 'found' || (older && (updateReady.peek() || updateStale.peek()))) {
      const r = await applyUpdate();
      if (!live.current || r === 'started') return;
      if (r === 'call') return setSt('call');
      // nothing waits any more (or the reset is guarded): never show a wrong message, look again
      if (!updateReady.peek() && !updateStale.peek()) return void (await recheck());
      return setSt('guarded');
    }
    return recheck();
  };
  const recheck = async (): Promise<void> => {
    if (st === 'checking') return;
    setSt('checking');
    const r = await checkNow();
    if (!live.current) return;
    setSt(r === 'current' ? 'current' : r === 'offline' ? 'offline' : 'found');
  };

  const title = older ? us('older').replace('{a}', APP_BUILD.slice(0, 8)).replace('{b}', (ann ?? '').slice(0, 8)) : st === 'found' ? us('apply') : st === 'checking' ? us('checking') : st === 'current' ? us('latest') : st === 'offline' ? us('offline') : us('check');
  const sub = older ? us('tap') : st === 'found' ? us('found') : st === 'call' ? us('call') : st === 'guarded' ? us('guarded') : '';
  return (
    <li>
      <button type="button" class="drawer-item" aria-busy={st === 'checking'} onClick={() => void run()}>
        <IconRefresh class={st === 'checking' ? 'spin' : ''} />
        <span>
          {title}
          <small class="drawer-sub" role="status" aria-live="polite">
            {sub}
          </small>
        </span>
      </button>
    </li>
  );
}

export function VersionLabel() {
  return <p class="drawer-version">{us('version').replace('{v}', versionLabel(APP_VERSION, APP_BUILD))}</p>;
}
