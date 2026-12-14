import { useState } from 'preact/hooks';
import { fallbackEnabled, iceMode, setDirectConnection, setFallback } from '../../calls/rtc';
import { IconPhone } from '../../ui/Icons';
import { Tile } from '../settings/ui';
import { callsAvailable, directOnly } from './host';
import { ct } from './strings';

type Mode = 'relay' | 'fallback' | 'direct';

const readMode = (): Mode => (iceMode() === 'all' ? 'direct' : fallbackEnabled() ? 'fallback' : 'relay');

/** The two stored switches (`calls.direct`, `calls.fallback`, ADR-008) as ONE choice, so the settings cannot contradict themselves. */
function saveMode(m: Mode): void {
  setDirectConnection(m === 'direct');
  if (m !== 'direct') setFallback(m === 'fallback'); // the stored fallback value is left alone while "directly" is chosen
}

const OPTIONS: { id: Mode; title: 'modeRelay' | 'modeFallback' | 'modeDirect'; hint: 'modeRelayHint' | 'modeFallbackHint' | 'modeDirectHint' }[] = [
  { id: 'relay', title: 'modeRelay', hint: 'modeRelayHint' },
  { id: 'fallback', title: 'modeFallback', hint: 'modeFallbackHint' },
  { id: 'direct', title: 'modeDirect', hint: 'modeDirectHint' },
];

/**
 * Settings item "Calls": how a call finds its way to the other person. One choice of three (default: through the server, then directly).
 * Rendered by Settings with one line: <DirectToggle />. Renders nothing when calls are unavailable.
 */
export function DirectToggle() {
  const [mode, setMode] = useState<Mode>(readMode);
  if (!callsAvailable.value) return null;
  const head = (
    <div class="srow static">
      <Tile icon={IconPhone} tone="green" />
      <span class="srow-main">
        <span class="srow-label">{ct('callsTitle')}</span>
      </span>
    </div>
  );
  if (directOnly.value) {
    // STUN-only server: there is no relay, so the choice would mean nothing. Say it plainly instead.
    return (
      <>
        {head}
        <p class="sg-note muted">{ct('directOnly')}</p>
      </>
    );
  }
  return (
    <>
      {head}
      <div role="radiogroup" aria-label={ct('callsTitle')}>
        {OPTIONS.map((o) => (
          <label key={o.id} class={`srow opt noicon${mode === o.id ? ' on' : ''}`}>
            <input
              type="radio"
              name="calls-mode"
              value={o.id}
              checked={mode === o.id}
              onChange={() => {
                saveMode(o.id);
                setMode(o.id);
              }}
            />
            <span class="srow-main">
              <span class="srow-label">{ct(o.title)}</span>
              <span class="srow-sub">{ct(o.hint)}</span>
            </span>
          </label>
        ))}
      </div>
    </>
  );
}
