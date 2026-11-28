import type { OutgoingStatus } from '../../engine';
import { t } from '../../i18n';

const LABEL: Record<OutgoingStatus | 'failed', string> = {
  pending: 'tick.pending',
  sent: 'tick.sent',
  delivered: 'tick.delivered',
  read: 'tick.read',
  failed: 'tick.failed',
};

/** Clock (pending), one check (sent), two grey (delivered), two accent (read), exclamation (failed). */
export function Ticks({ status }: { status: OutgoingStatus | 'failed' }) {
  return (
    <svg class={`tick tick-${status}`} data-status={status} role="img" aria-label={t(LABEL[status])} width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      {status === 'pending' && (
        <>
          <circle cx="9" cy="9" r="6" />
          <path d="M9 5.8V9l2.2 1.4" />
        </>
      )}
      {status === 'sent' && <path d="M4.5 9.5l3 3 6-7" />}
      {(status === 'delivered' || status === 'read') && (
        <>
          <path d="M2.2 9.5l3 3 6-7" />
          <path d="M8.4 12.2l.4.3 6.4-7.5" />
        </>
      )}
      {status === 'failed' && (
        <>
          <circle cx="9" cy="9" r="6.4" />
          <path d="M9 5.6v4M9 12.2v.01" />
        </>
      )}
    </svg>
  );
}
