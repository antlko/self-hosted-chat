import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Qr } from '../../ui/Qr';
import { InviteActions } from '../chats/InviteActions';
import { Group, Pad, Segmented } from '../settings/ui';
import { api } from './api';
import { ad } from './strings';

export type Mode = 'invite' | 'open' | 'closed';
type Uses = '1' | '5' | '20';

/** Registration mode (Segmented, the same control as the rest of Settings) and registration invites with a QR code. */
export function Registration() {
  const [mode, setMode] = useState<Mode | null>(null);
  const [uses, setUses] = useState<Uses>('1');
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    api<{ mode: Mode }>('GET', '/api/admin/registration').then((r) => setMode(r.mode), () => toast(t('admin.failed')));
  }, []);

  const pick = (m: Mode) => {
    const prev = mode;
    const n = ++seq.current;
    setMode(m); // optimistic: the thumb moves at once; a failed request moves it back and says so
    api<{ mode: Mode }>('PUT', '/api/admin/registration', { mode: m }).then(
      (r) => {
        if (n === seq.current && r?.mode) setMode(r.mode);
        toast(ad('saved'));
      },
      () => {
        if (n === seq.current) setMode(prev);
        toast(t('admin.failed'));
      },
    );
  };

  const invite = async () => {
    setBusy(true);
    try {
      const { code } = await engine.createRegistrationInvite({ maxUses: Number(uses) }); // 30 days; the link is kept sealed so Settings can list it
      setLink(`${location.origin}/j#${code}`);
    } catch {
      toast(t('admin.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Group head={ad('regMode')} i={0} foot={mode ? ad(`modeHint_${mode}`) : undefined}>
        <div class="ad-seg">
          <Segmented<Mode>
            value={mode ?? 'invite'}
            label={t('admin.registration')}
            options={[{ id: 'invite', text: t('admin.mode.invite') }, { id: 'open', text: t('admin.mode.open') }, { id: 'closed', text: t('admin.mode.closed') }]}
            onPick={pick}
          />
        </div>
      </Group>
      <Group head={ad('inviteHead')} i={1} foot={ad('inviteHint')}>
        <Pad class="ad-invite-form">
          <span class="ad-label" id="ad-uses">
            {ad('uses')}
          </span>
          <Segmented<Uses> value={uses} label={ad('uses')} options={[{ id: '1', text: ad('uses1') }, { id: '5', text: ad('uses5') }, { id: '20', text: ad('uses20') }]} onPick={setUses} />
          <button type="button" class="btn primary" disabled={busy} onClick={() => void invite()}>
            {ad('inviteBtn')}
          </button>
          {link && (
            <div class="invite">
              <Qr text={link} />
              <InviteActions link={link} />
            </div>
          )}
        </Pad>
      </Group>
    </>
  );
}
