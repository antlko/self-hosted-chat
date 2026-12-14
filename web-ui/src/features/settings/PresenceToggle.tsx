import { useEffect, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { IconEye } from '../../ui/Icons';
import { SwitchRow } from './ui';

/** "Show when I was online" (on by default). The server enforces it in both directions; this is only the switch. */
export function PresenceToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    engine.getShowPresence().then((v) => live && setOn(v), () => live && setOn(true));
    return () => {
      live = false;
    };
  }, []);
  const flip = () => {
    if (on === null || busy) return;
    const next = !on;
    setBusy(true);
    engine.setShowPresence(next).then(
      () => setOn(next),
      () => toast(t('on.err.generic')),
    ).finally(() => setBusy(false));
  };
  return <SwitchRow icon={IconEye} tone="purple" label={t('settings.presence')} on={on === true} disabled={on === null || busy} onToggle={flip} hint={t('settings.presence.hint')} hintId="presence-hint" />;
}
