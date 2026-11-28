import { useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { IconUser, IconUsers } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import { navigate, chatPath } from '../../app/router';

export function NewChat() {
  const [step, setStep] = useState<'kind' | 'name'>('kind');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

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
        </div>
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
