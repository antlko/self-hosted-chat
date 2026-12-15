import { useEffect, useState } from 'preact/hooks';
import { catchingUp, connection, connectionDiag, retryConnection } from '../../app/state';
import { t } from '../../i18n';

/** After this many failed attempts in a row we stop saying "Connecting" and say what is true. */
export const UNREACHABLE_AFTER = 2;

/** True while the server cannot be reached (>= 2 failed attempts in a row, not yet connected). Reads signals: reactive inside a render. */
export function isUnreachable(): boolean {
  const c = connection.value;
  return (c === 'connecting' || c === 'waiting') && connectionDiag.value.failures >= UNREACHABLE_AFTER;
}

/**
 * The calm strip under the header: "Can't reach the server. Check the network." with a "Try again" button that connects right now.
 * `offline`: also show the plain "Waiting for network" strip (the chat list does; a chat header already says it).
 */
export function ConnBar({ offline = false }: { offline?: boolean }) {
  const unreachable = isUnreachable();
  const failures = connectionDiag.value.failures;
  const connected = connection.value === 'connected';
  const [tapped, setTapped] = useState(false);
  // a new failure (or a success) ends the "trying" feedback
  useEffect(() => setTapped(false), [failures, connected]);
  if (unreachable) {
    return (
      <div class="netbar unreachable" role="status">
        <span>{tapped ? t('chat.connecting') : t('conn.unreachable')}</span>
        {!tapped && (
          <button
            type="button"
            class="netbar-retry"
            onClick={() => {
              setTapped(true);
              retryConnection();
            }}
          >
            {t('conn.retry')}
          </button>
        )}
      </div>
    );
  }
  const plainOffline = connection.value === 'waiting' || (typeof navigator !== 'undefined' && navigator.onLine === false);
  if (offline && plainOffline) {
    return (
      <div class="netbar" role="status">
        {t('conn.offline')}
      </div>
    );
  }
  if (offline && catchingUp.value && connection.value === 'connected') {
    return (
      <div class="netbar catchup" role="status">
        {t('conn.catchingUp')}
      </div>
    );
  }
  return null;
}
