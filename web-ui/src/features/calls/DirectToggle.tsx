import { useState } from 'preact/hooks';
import { iceMode, setDirectConnection } from '../../calls/rtc';
import { callsAvailable, directOnly } from './host';
import { ct } from './strings';

/**
 * Settings item: "Direct connection" (off = relay-only, IPs hidden; on = peer-to-peer candidates, faster but the peer sees your IP).
 * Rendered by Settings with one line: <DirectToggle />. Renders nothing when calls are unavailable.
 */
export function DirectToggle() {
  const [on, setOn] = useState(iceMode() === 'all');
  if (!callsAvailable.value) return null;
  if (directOnly.value) {
    // STUN-only server: there is no relay, so a "direct connection" switch would mean nothing. Say it plainly instead.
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
      <label class="row" style={{ display: 'flex', alignItems: 'center', gap: '12px', minBlockSize: '44px' }}>
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            const v = (e.target as HTMLInputElement).checked;
            setDirectConnection(v);
            setOn(v);
          }}
        />
        <span>{ct('direct')}</span>
      </label>
    </section>
  );
}
