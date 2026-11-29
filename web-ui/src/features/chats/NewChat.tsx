import { useRef, useState } from 'preact/hooks';
import { engine, entry, type Entry } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { IconUser, IconUsers } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import { navigate, chatPath } from '../../app/router';
import { Lazy } from '../../ui/Lazy';
import { IconScan, cameraSupported, parseLinkInput } from '../onboarding/Onboarding';
import { sc } from '../onboarding/scanStrings';
import { jn } from './joinStrings';

export function NewChat() {
  const [step, setStep] = useState<'kind' | 'name' | 'join'>('kind');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [linkErr, setLinkErr] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scanBtn = useRef<HTMLButtonElement>(null);
  // The join itself is the one the app already runs for an invite link opened by a registered user (Shell: engine.joinWithInvite, same
  // error toast, then the joined chat opens): handing it an `invite` entry is all that is needed. It is in flight while the entry is set.
  const joining = entry.value.kind === 'invite';

  const submitEntry = (p: Entry | null) => {
    if (joining) return;
    if (!p || p.kind !== 'invite') {
      setLinkErr(true); // a setup link is only for the first admin: the normal "not an invite" text
      return;
    }
    setLinkErr(false);
    entry.value = p;
  };

  const create = async (kind: 'direct' | 'group', n?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const id = await engine.createChat(kind, n);
      navigate(`${chatPath(id)}/invite`, { replace: true });
    } catch {
      toast(t('on.err.generic'));
      setBusy(false);
    }
  };

  return (
    <Screen title={t('newchat.title')} back="/">
      {step === 'kind' ? (
        <div class="choices">
          <button type="button" class="choice" disabled={busy} onClick={() => void create('direct')}>
            <IconUser />
            {t('newchat.one')}
          </button>
          <button type="button" class="choice" disabled={busy} onClick={() => setStep('name')}>
            <IconUsers />
            {t('newchat.group')}
          </button>
          <button type="button" class="choice" disabled={busy} onClick={() => setStep('join')}>
            <IconScan />
            {jn('choice')}
          </button>
        </div>
      ) : step === 'join' ? (
        <form
          class="card flat"
          onSubmit={(e) => {
            e.preventDefault();
            submitEntry(parseLinkInput(link));
          }}
        >
          <label class="field-label" for="jlink">
            {jn('label')}
          </label>
          <input id="jlink" class="input" type="text" inputMode="url" autocomplete="off" autocapitalize="off" spellcheck={false} autofocus value={link} onInput={(e) => { setLinkErr(false); setLink((e.target as HTMLInputElement).value); }} />
          {linkErr && (
            <p class="error" role="alert">
              {t('on.err.link')}
            </p>
          )}
          {cameraSupported() && (
            <button type="button" class="btn secondary" ref={scanBtn} disabled={joining} onClick={() => setScanning(true)}>
              <IconScan />
              {sc('btn')}
            </button>
          )}
          <button type="submit" class="btn primary" disabled={joining || !link.trim()}>
            {joining ? jn('joining') : jn('go')}
          </button>
          {scanning && (
            <Lazy
              load={() => import('../onboarding/Scan')}
              pick={(m) => m.Scan}
              onEntry={(p: Entry) => {
                setScanning(false);
                submitEntry(p);
              }}
              onClose={() => {
                setScanning(false);
                scanBtn.current?.focus();
              }}
            />
          )}
        </form>
      ) : (
        <form
          class="card flat"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void create('group', name.trim());
          }}
        >
          <label class="field-label" for="gname">
            {t('newchat.name')}
          </label>
          <input id="gname" class="input" type="text" maxLength={100} autofocus autocomplete="off" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <button type="submit" class="btn primary" disabled={busy || !name.trim()}>
            {t('newchat.create')}
          </button>
        </form>
      )}
    </Screen>
  );
}
