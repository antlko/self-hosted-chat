import { useEffect, useRef, useState } from 'preact/hooks';
import { settingsTarget } from '../../app/drawer';
import { unconfirmedCode } from '../../app/recovery';
import { connection, engine } from '../../app/state';
import { chooseLang, chooseTheme, theme, type Theme } from '../../app/prefs';
import { toast } from '../../app/toast';
import { type Lang, lang, t } from '../../i18n';
import { Lazy } from '../../ui/Lazy';
import { prefetchIdle } from '../../ui/motion';
import { versionLabel } from '../../pwa/version';
import { IconDevice, IconFolder, IconGlobe, IconLogout, IconPalette, IconShield, IconTrash } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import './settings.css';
import { copyText } from '../chats/InviteActions';
import { DirectToggle } from '../calls/DirectToggle';
import { openOverlay } from '../../ui/overlays';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { PhotoControl } from '../profile/PhotoControl';
import { ActiveInvites } from './ActiveInvites';
import { AppLock } from './AppLock';
import { navigate } from '../../app/router';
import { fs } from '../chats/foldersStrings';
import { PresenceToggle } from './PresenceToggle';
import { settingsItems } from './slots';
import { Group, Pad, Row, Segmented, Tile } from './ui';
import { ss } from './strings';
import { cc } from '../colors/strings';
import { pb } from '../profilebg/strings';
import { useOwnProfile } from '../../app/profile';

const LANG_NAMES: Record<Lang, string> = { en: 'English', ru: 'Русский', uk: 'Українська' };
const THEMES: Theme[] = ['system', 'light', 'dark'];

// Stable module-level loaders (ui/Lazy and ui/motion `prefetch` key their cache on the identity): never inline `() => import()` in a render.
const loadOldDevice = () => import('../move/OldDevice');
const loadCreateCode = () => import('../recovery/CreateCode');
const loadRecoverySettings = () => import('../recovery/RecoverySettings');
const loadListColor = () => import('../colors/ListColorSection');
const loadAdmin = () => import('../admin/Admin');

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
      class="row-form name-field"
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
        <Lazy load={loadOldDevice} pick={(m) => m.OldDevice} onClose={close} />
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
          <Lazy load={loadCreateCode} pick={(m) => m.CreateCode} onDone={back} onCancel={back} />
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

/** The last group: leaving this device (account stays) or deleting the account for good. */
function AccountSection({ i }: { i: number }) {
  return (
    <Group head={t('acct.title')} hint={t('acct.signout.hint')} i={i}>
      <Row icon={IconDevice} tone="blue" chevron label={t('move.toOther')} onClick={() => openOverlay({ id: 'move-device', kind: 'dialog', label: t('move.toOther'), render: (close) => <MoveDialog close={close} /> })} />
      <Row icon={IconLogout} tone="orange" label={t('acct.signout')} onClick={() => openOverlay({ id: 'erase-device', kind: 'dialog', label: t('erase.title'), render: (close) => <EraseDialog close={close} /> })} />
      <Row danger icon={IconTrash} tone="red" label={t('acct.delete')} onClick={() => openOverlay({ id: 'delete-account', kind: 'dialog', label: t('acct.delete'), render: (close) => <DeleteDialog close={close} /> })} />
    </Group>
  );
}

function SegRow({ icon, tone, label, children }: { icon: Parameters<typeof Tile>[0]['icon']; tone: Parameters<typeof Tile>[0]['tone']; label: string; children: preact.ComponentChildren }) {
  return (
    <div class="srow-seg">
      <div class="srow static">
        <Tile icon={icon} tone={tone} />
        <span class="srow-main">
          <span class="srow-label">{label}</span>
        </span>
      </div>
      {children}
    </div>
  );
}

export function Settings() {
  const fp = engine.me.fingerprint.match(/.{1,4}/g)?.join(' ') ?? '';
  const l = lang.value;
  const admin = engine.me.role === 'admin';
  const extra = settingsItems.list();
  const own = useOwnProfile();
  // warm the chunks of the dialogs and sections this page opens, one per idle slot
  useEffect(() => prefetchIdle(loadRecoverySettings, loadOldDevice, loadCreateCode, ...(admin ? [loadAdmin] : [])), [admin]);
  return (
    <Screen title={t('settings.title')} back="/">
      <div class="settings">
        <section class="sg profile" style="--i:0">
          <div class="sg-card sg-pad">
            <PhotoControl size={96} actions />
            <NameField />
            <p class="profile-fp">{fp.split(' ').slice(0, 4).join(' ')}…</p>
          </div>
        </section>
        <Group head={ss('appearance')} i={1}>
          <SegRow icon={IconPalette} tone="purple" label={t('settings.theme')}>
            <Segmented value={theme.value} label={t('settings.theme')} options={THEMES.map((id) => ({ id, text: t(`settings.theme.${id}`) }))} onPick={chooseTheme} />
          </SegRow>
          <SegRow icon={IconGlobe} tone="blue" label={t('settings.language')}>
            <Segmented value={l} label={t('settings.language')} options={(Object.keys(LANG_NAMES) as Lang[]).map((id) => ({ id, text: LANG_NAMES[id] }))} onPick={(v) => void chooseLang(v)} />
          </SegRow>
          <Row icon={IconPalette} tone="teal" chevron label={pb('row')} sub={own?.bg ? (own.bgShare ? pb('rowShared') : pb('rowLocal')) : pb('rowNone')} onClick={() => navigate('/settings/profile-background')} />
          <Row icon={IconPalette} tone="orange" label={pb('themes')} sub={pb('themesSoon')} disabled onClick={() => undefined} />
          <Pad class="sg-colors">
            <p class="sg-sub">{cc('listTitle')}</p>
            <Lazy load={loadListColor} pick={(m) => m.ListColorSection} />
          </Pad>
        </Group>
        <Group head={ss('chats')} i={2}>
          <Row icon={IconFolder} tone="orange" chevron label={fs('open')} onClick={() => navigate('/folders')} />
        </Group>
        <Group head={ss('privacy')} i={3}>
          <AppLock />
          <PresenceToggle />
          <DirectToggle />
          <Lazy load={loadRecoverySettings} pick={(m) => m.RecoverySettings} />
          <Row
            icon={IconShield}
            tone="teal"
            label={t('settings.fingerprint')}
            sub={<span class="fp-mono">{fp}</span>}
            onClick={() => void copyText(engine.me.fingerprint).then((ok) => ok && toast(t('common.copied')))}
          />
        </Group>
        <ActiveInvites i={4} />
        {extra.map((e, n) => (
          <div key={e.id} class="sg" style={`--i:${Math.min(5 + n, 8)}`}>
            <div class="sg-card sg-pad sg-extra">
              <e.component />
            </div>
          </div>
        ))}
        {admin && (
          <Group head={ss('admin')} i={6}>
            <Pad class="sg-admin">
              <Lazy load={loadAdmin} pick={(m) => m.Admin} />
            </Pad>
          </Group>
        )}
        <AccountSection i={7} />
        <p class="settings-version">
          {ss('version')} {versionLabel()}
        </p>
      </div>
    </Screen>
  );
}
