import { useEffect, useRef, useState } from 'preact/hooks';
import { settingsTarget } from '../../app/drawer';
import { unconfirmedCode } from '../../app/recovery';
import { connection, engine } from '../../app/state';
import { chooseLang, chooseTheme, theme, type Theme } from '../../app/prefs';
import { toast } from '../../app/toast';
import { type Lang, lang, t } from '../../i18n';
import { Lazy } from '../../ui/Lazy';
import { Screen } from '../../ui/Screen';
import { copyText } from '../chats/InviteActions';
import { DirectToggle } from '../calls/DirectToggle';
import { openOverlay } from '../../ui/overlays';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { PhotoControl } from '../profile/PhotoControl';
import { ActiveInvites } from './ActiveInvites';
import { AppLock } from './AppLock';
import { PresenceToggle } from './PresenceToggle';
import { settingsItems } from './slots';
import { Hint } from '../../ui/Hint';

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

export function NameField() {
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
  // closing the panel (Back, Escape, a click on the chat beside it) must not drop an edited name: save it on the way out
  const latest = useRef({ name: '', dirty: false });
  latest.current = { name: name.trim(), dirty };
  const sent = useRef<string | null>(null); // the name last saved or in flight: Save then Back must not save it twice
  useEffect(
    () => () => {
      const { name: n, dirty: d } = latest.current;
      if (!d || n === sent.current) return;
      engine.setProfile({ name: n }).then(
        () => toast(t('settings.saved')),
        () => undefined, // refused (invalid name, locked): stay silent, never claim success
      );
    },
    [],
  );
  return (
    <form
      class="row-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty) return;
        const n = name.trim();
        sent.current = n;
        engine.setProfile({ name: n }).then(
          () => {
            setOrig(n);
            toast(t('settings.saved'));
          },
          () => {
            if (sent.current === n) sent.current = null;
            toast(t('on.err.generic'));
          },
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

type RecState = 'loading' | 'none' | 'has' | 'unknown';

/** The "Move to another device" flow (lazy chunk) in the same frame as the erase warning. */
function MoveDialog({ close }: { close: () => void }) {
  return (
    <div class="erase-dialog">
      <div class="card">
        <Lazy load={() => import('../move/OldDevice')} pick={(m) => m.OldDevice} onClose={close} />
      </div>
    </div>
  );
}

function EraseDialog({ close }: { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<RecState>('loading');
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const loadRec = () =>
    void Promise.resolve()
      .then(() => engine.recoveryStatus())
      .then((r) => setRec(r.exists && !unconfirmedCode() ? 'has' : 'none'), () => setRec('unknown'));
  useEffect(loadRec, []);
  // the overlay host focuses the dialog itself after mount: take the focus afterwards so Cancel is the default
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);
  if (moving) return <MoveDialog close={() => setMoving(false)} />;
  if (creating) {
    const back = () => {
      setCreating(false);
      loadRec();
    };
    return (
      <div class="erase-dialog">
        <div class="card">
          <Lazy load={() => import('../recovery/CreateCode')} pick={(m) => m.CreateCode} onDone={back} onCancel={back} />
        </div>
      </div>
    );
  }
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{t('erase.title')}</h3>
        <p>{t('erase.body')}</p>
        {rec !== 'loading' && <p class="erase-warn">{t(rec === 'has' ? 'erase.warn.has' : rec === 'none' ? 'erase.warn.none' : 'erase.warn.unknown')}</p>}
        <div class="stack">
          {rec === 'none' && (
            <button type="button" class="btn primary" disabled={busy} onClick={() => setCreating(true)}>
              {t('erase.createCode')}
            </button>
          )}
          {connection.value === 'connected' && (
            <button type="button" class="btn primary" disabled={busy} onClick={() => setMoving(true)}>
              {t('move.toOther')}
            </button>
          )}
          <button type="button" class="btn danger" disabled={busy || rec === 'loading'} onClick={() => { if (rec === 'loading') return; setBusy(true); void eraseThisDevice(); }}>
            {t(busy ? 'erase.working' : rec === 'none' ? 'erase.anyway' : 'erase.confirm')}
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
      <h4 class="section">
        {t('acct.title')}
        <Hint>{t('acct.signout.hint')}</Hint>
      </h4>
      <div class="stack">
        <button type="button" class="btn secondary" onClick={() => openOverlay({ id: 'move-device', kind: 'dialog', label: t('move.toOther'), render: (close) => <MoveDialog close={close} /> })}>
          {t('move.toOther')}
        </button>
        <button type="button" class="btn secondary" onClick={() => openOverlay({ id: 'erase-device', kind: 'dialog', label: t('erase.title'), render: (close) => <EraseDialog close={close} /> })}>
          {t('acct.signout')}
        </button>
        <button type="button" class="btn secondary danger-text" onClick={() => openOverlay({ id: 'delete-account', kind: 'dialog', label: t('acct.delete'), render: (close) => <DeleteDialog close={close} /> })}>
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
          <h4 class="section">
            {t('lock.title')}
            <Hint>{t('lock.desc')}</Hint>
          </h4>
          <AppLock />
        </section>
        <Lazy load={() => import('../recovery/RecoverySettings')} pick={(m) => m.RecoverySettings} />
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
