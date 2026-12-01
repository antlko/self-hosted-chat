import { useEffect, useState } from 'preact/hooks';
import { formatWait } from '../../app/applock';
import { t } from '../../i18n';

/** Milliseconds left until `until` (absolute epoch), re-rendering twice a second while it counts down. 0 = nothing to wait for. */
export function useCountdown(until: number): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (until <= Date.now()) return;
    const id = setInterval(() => {
      tick((n) => n + 1);
      if (Date.now() >= until) clearInterval(id);
    }, 500);
    return () => clearInterval(id);
  }, [until]);
  return Math.max(0, until - Date.now());
}

/** "Too many wrong attempts. Try again in 0:29." (renders nothing when there is no wait). */
export function LockWait({ left }: { left: number }) {
  if (left <= 0) return null;
  return (
    <p class="error lock-wait" role="status">
      {t('lock.wait', { time: formatWait(left) })}
    </p>
  );
}
