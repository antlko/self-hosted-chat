import { useState } from 'preact/hooks';
import { fallbackEnabled, iceMode, setDirectConnection, setFallback } from '../../calls/rtc';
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
  if (directOnly.value) {
    // STUN-only server: there is no relay, so the choice would mean nothing. Say it plainly instead.
    return (
      <section>
        <h4 class="section">{ct('callsTitle')}</h4>
        <p class="muted">{ct('directOnly')}</p>
      </section>
    );
  }
  return (
    <section>
      <h4 class="section">{ct('callsTitle')}</h4>
      <div role="radiogroup" aria-label={ct('callsTitle')}>
        {OPTIONS.map((o) => (
          <label key={o.id} class="row" style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minBlockSize: '44px', paddingBlock: '8px' }}>
            <input
              type="radio"
              name="calls-mode"
              value={o.id}
              checked={mode === o.id}
              style={{ marginBlockStart: '4px' }}
              onChange={() => {
                saveMode(o.id);
                setMode(o.id);
              }}
            />
            <span>
              {ct(o.title)}
              <span class="muted" style={{ display: 'block', fontSize: '14px' }}>{ct(o.hint)}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
