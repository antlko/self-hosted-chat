import { useEffect, useState } from 'preact/hooks';
import { fallbackEnabled, iceMode, setFallback } from '../../calls/rtc';
import { callsAvailable, directOnly } from './host';
import { ctl } from './strings.lazy';

/**
 * Settings item (lazy chunk, registered next to the Direct connection switch): "Direct connection fallback" (default ON, ADR-008).
 * Hidden when there is nothing to decide: STUN-only server (already direct) or the Direct connection switch is on (direct from the start).
 */
export function FallbackRow() {
  const [on, setOn] = useState(fallbackEnabled());
  const [direct, setDirect] = useState(iceMode() === 'all');
  useEffect(() => {
    const h = (): void => setDirect(iceMode() === 'all');
    window.addEventListener('calls-direct-changed', h);
    return () => window.removeEventListener('calls-direct-changed', h);
  }, []);
  if (!callsAvailable.value || directOnly.value || direct) return null;
  return (
    <section>
      <label class="row" style={{ display: 'flex', alignItems: 'center', gap: '12px', minBlockSize: '44px' }}>
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            const v = (e.target as HTMLInputElement).checked;
            setFallback(v);
            setOn(v);
          }}
        />
        <span>{ctl('fallback')}</span>
      </label>
      <p class="muted">{ctl('fallbackHint')}</p>
    </section>
  );
}
