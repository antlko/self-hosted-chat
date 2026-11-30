import { useEffect, useRef, useState } from 'preact/hooks';
import { settingsTarget } from '../../app/drawer';
import { appLock, engine } from '../../app/state';
import { chooseLang, chooseTheme, theme, type Theme } from '../../app/prefs';
import { toast } from '../../app/toast';
import { EngineError } from '../../engine';
import { type Lang, lang, t } from '../../i18n';
import { Lazy } from '../../ui/Lazy';
import { Screen } from '../../ui/Screen';
import { copyText } from '../chats/InviteActions';
import { DirectToggle } from '../calls/DirectToggle';
import { openOverlay } from '../../ui/overlays';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { PhotoControl } from '../profile/PhotoControl';
import { ActiveInvites } from './ActiveInvites';
import { PresenceToggle } from './PresenceToggle';
import { settingsItems } from './slots';

const LANG_NAMES: Record<Lang, string> = { en: 'English', ru: 'Русский', uk: 'Українська' };
const THEMES: Theme[] = ['system', 'light', 'dark'];

function Segmented<T extends string>({ value, options, label, onPick }: { value: T; options: { id: T; text: string }[]; label: string; onPick: (v: T) => void }) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} class={o.id === value ? 'on' : ''} onClick={() => onPick(o.id)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}

function NameField() {
  const [name, setName] = useState('');
  const [orig, setOrig] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void engine.getProfile().then((p) => {
      setName(p?.name ?? '');
      setOrig(p?.name ?? '');
    });
    if (settingsTarget.peek() === 'name') {
      // opened from the menu's profile card: land on the name field (after the screen took the focus itself)
      settingsTarget.value = null;
      const id = setTimeout(() => input.current?.focus(), 0);
      return () => clearTimeout(id);
    }
  }, []);
  const dirty = name.trim() !== orig && name.trim().length > 0;
  return (
    <form
      class="row-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty) return;
        engine.setProfile({ name: name.trim() }).then(
          () => {
            setOrig(name.trim());
            toast(t('settings.saved'));
          },
          () => toast(t('on.err.generic')),
        );
      }}
    >
      <input ref={input} class="input" type="text" maxLength={60} aria-label={t('settings.name')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      {dirty && (
        <button type="submit" class="btn primary small">
          {t('common.save')}
        </button>
      )}
    </form>
  );
}

function AppLock() {
  const enabled = appLock.value.enabled;
  const [mode, setMode] = useState<'idle' | 'set' | 'change' | 'off'>('idle');
  const [oldP, setOldP] = useState('');
  const [newP, setNewP] = useState('');
  const [err, setErr] = useState('');
  const reset = () => {
    setMode('idle');
    setOldP('');
    setNewP('');
    setErr('');
  };
  const run = async (e: Event) => {
    e.preventDefault();
    try {
      if (mode === 'set') await engine.enableAppLock(newP);
      else if (mode === 'off') await engine.disableAppLock(oldP);
      else if (mode === 'change') {
        await engine.disableAppLock(oldP);
        await engine.enableAppLock(newP);
      }
      appLock.value = { enabled: mode !== 'off' };
      reset();
    } catch (x) {
      setErr(x instanceof EngineError && x.code === 'WRONG_PASSPHRASE' ? t('lock.wrong') : t('on.err.generic'));
    }
  };
  if (mode !== 'idle') {
    return (
      <form class="stack" onSubmit={run}>
        {mode !== 'set' && <input class="input" type="password" autocomplete="current-password" aria-label={t('lock.pass')} placeholder={t('lock.pass')} autofocus value={oldP} onInput={(e) => setOldP((e.target as HTMLInputElement).value)} />}
        {mode !== 'off' && <input class="input" type="password" autocomplete="new-password" aria-label={t('lock.new')} placeholder={t('lock.new')} autofocus={mode === 'set'} value={newP} onInput={(e) => setNewP((e.target as HTMLInputElement).value)} />}
        {err && <p class="error" role="alert">{err}</p>}
        <span class="confirm">
          <button type="submit" class="btn primary" disabled={(mode !== 'set' && !oldP) || (mode !== 'off' && !newP)}>
            {t('common.save')}
          </button>
          <button type="button" class="btn text" onClick={reset}>
            {t('common.cancel')}
          </button>
        </span>
      </form>
    );
  }
  return enabled ? (
    <div class="stack">
      <button type="button" class="btn secondary" onClick={() => setMode('change')}>{t('lock.change')}</button>
      <button type="button" class="btn secondary" onClick={() => setMode('off')}>{t('lock.off')}</button>
      <button type="button" class="btn secondary" onClick={() => void engine.lock()}>{t('lock.now')}</button>
    </div>
  ) : (
    <button type="button" class="btn secondary" onClick={() => setMode('set')}>{t('lock.set')}</button>
  );
}

function EraseDialog({ close }: { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  // the overlay host focuses the dialog itself after mount: take the focus afterwards so Cancel is the default
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{t('erase.title')}</h3>
        <p>{t('erase.body')}</p>
        <div class="stack">
          <button type="button" class="btn danger" disabled={busy} onClick={() => { setBusy(true); void eraseThisDevice(); }}>
            {t(busy ? 'erase.working' : 'erase.confirm')}
          </button>
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

function DeleteDialog({ close }: { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'last-admin' | 'offline' | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    const r = await deleteAccountAndErase();
    if (r) {
      setProblem(r);
      setBusy(false);
    }
  };
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{t('acct.delete')}</h3>
        <p>{t('acct.delete.body')}</p>
        {problem && (
          <p class="error" role="alert">
            {t(problem === 'offline' ? 'acct.offline' : 'acct.lastAdmin')}
          </p>
        )}
        <div class="stack">
          <button type="button" class="btn danger" disabled={busy} onClick={() => void go()}>
            {t(busy ? 'acct.working' : 'acct.delete.confirm')}
          </button>
          {problem === 'offline' && (
            <button type="button" class="btn secondary" disabled={busy} onClick={() => { setBusy(true); void signOutKeepingAccount(); }}>
              {t('acct.signoutAnyway')}
            </button>
          )}
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The last section: leaving this device (account stays) or deleting the account for good. */
function AccountSection() {
  return (
    <section>
      <h4 class="section">{t('acct.title')}</h4>
      <p class="set-hint">{t('acct.signout.hint')}</p>
      <div class="stack">
        <button type="button" class="btn secondary" onClick={() => openOverlay({ id: 'erase-device', label: t('erase.title'), render: (close) => <EraseDialog close={close} /> })}>
          {t('acct.signout')}
        </button>
        <button type="button" class="btn secondary danger-text" onClick={() => openOverlay({ id: 'delete-account', label: t('acct.delete'), render: (close) => <DeleteDialog close={close} /> })}>
          {t('acct.delete')}
        </button>
      </div>
    </section>
  );
}

export function Settings() {
  const fp = engine.me.fingerprint.match(/.{1,4}/g)?.join(' ') ?? '';
  const l = lang.value;
  return (
    <Screen title={t('settings.title')} back="/">
      <div class="settings">
        <section>
          <h4 class="section">{t('settings.name')}</h4>
          <PhotoControl size={72} actions />
          <NameField />
        </section>
        <section>
          <h4 class="section">{t('settings.language')}</h4>
          <Segmented value={l} label={t('settings.language')} options={(Object.keys(LANG_NAMES) as Lang[]).map((id) => ({ id, text: LANG_NAMES[id] }))} onPick={(v) => void chooseLang(v)} />
        </section>
        <section>
          <h4 class="section">{t('settings.theme')}</h4>
          <Segmented value={theme.value} label={t('settings.theme')} options={THEMES.map((id) => ({ id, text: t(`settings.theme.${id}`) }))} onPick={chooseTheme} />
        </section>
        <PresenceToggle />
        <ActiveInvites />
        <section>
          <h4 class="section">{t('lock.title')}</h4>
          <p class="set-hint">{t('lock.desc')}</p>
          <AppLock />
        </section>
        <section>
          <h4 class="section">{t('settings.fingerprint')}</h4>
          <button type="button" class="fingerprint" onClick={() => void copyText(engine.me.fingerprint).then((ok) => ok && toast(t('common.copied')))}>
            {fp}
          </button>
        </section>
        <DirectToggle />
        {settingsItems.list().map((e) => <e.component key={e.id} />)}
        {engine.me.role === 'admin' && <Lazy load={() => import('../admin/Admin')} pick={(m) => m.Admin} />}
        <AccountSection />
      </div>
    </Screen>
  );
}
