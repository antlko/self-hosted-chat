import { useEffect, useRef, useState } from 'preact/hooks';
import { settingsTarget } from '../../app/drawer';
import { unconfirmedCode } from '../../app/recovery';
import { connection, engine } from '../../app/state';
import { chooseLang, theme } from '../../app/prefs';
import { toast } from '../../app/toast';
import { type Lang, lang, t } from '../../i18n';
import { Lazy } from '../../ui/Lazy';
import { prefetchIdle } from '../../ui/motion';
import { versionLabel } from '../../pwa/version';
import { IconCopy, IconCrown, IconDevice, IconInfo, IconFolder, IconGlobe, IconKey, IconLogout, IconPalette, IconShield, IconTrash } from '../../ui/Icons';
import { loadAdminScreen } from '../../app/loaders';
import { Dialog, DialogAction } from '../../ui/Dialog';
import { Screen } from '../../ui/Screen';
import './settings.css';
import { copyText } from '../chats/InviteActions';
import { DirectToggle } from '../calls/DirectToggle';
import { openOverlay } from '../../ui/overlays';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { PhotoControl } from '../profile/PhotoControl';
import { IconPencil } from '../profile/icons';
import { ph } from '../profile/strings';
import { ProfileHero } from '../profilebg/ProfileHero';
import { ActiveInvites } from './ActiveInvites';
import { AppLock } from './AppLock';
import { navigate } from '../../app/router';
import { fs } from '../chats/foldersStrings';
import { PresenceToggle } from './PresenceToggle';
import { settingsItems } from './slots';
import { Group, Row, Segmented, Tile } from './ui';
import { MermaidModeRow } from '../article/MermaidModeRow';
import { ss } from './strings';
import { th } from '../themes/strings';
import { pb } from '../profilebg/strings';
import { useOwnProfile } from '../../app/profile';

const LANG_NAMES: Record<Lang, string> = { en: 'English', ru: 'Русский', uk: 'Українська' };

// Stable module-level loaders (ui/Lazy and ui/motion `prefetch` key their cache on the identity): never inline `() => import()` in a render.
const loadOldDevice = () => import('../move/OldDevice');
const loadCreateCode = () => import('../recovery/CreateCode');
const loadRecoverySettings = () => import('../recovery/RecoverySettings');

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
      <div class="name-wrap" style={`--nl:${Math.min(Math.max(name.length, 4), 22)}`}>
        <input ref={input} class="input" type="text" maxLength={60} aria-label={t('settings.name')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <button type="button" class="name-pen" tabIndex={-1} aria-label={ss('editName')} title={ss('editName')} onClick={() => input.current?.focus()}>
          <IconPencil width={16} height={16} />
        </button>
      </div>
      {dirty && (
        <button type="submit" class="btn primary small">
          {t('common.save')}
        </button>
      )}
    </form>
  );
}

type RecState = 'loading' | 'none' | 'has' | 'unknown';

/** The multi-step flows (move to another device, recovery code) keep their own content inside the shared dialog layer; `dlg-flow` only pads them. */
function Flow({ children }: { children: preact.ComponentChildren }) {
  return (
    <div class="dlg-flow">
      <div class="card">{children}</div>
    </div>
  );
}

/** The "Move to another device" flow (lazy chunk). */
function MoveDialog({ close }: { close: () => void }) {
  return (
    <Flow>
      <Lazy load={loadOldDevice} pick={(m) => m.OldDevice} onClose={close} />
    </Flow>
  );
}

function EraseDialog({ close }: { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<RecState>('loading');
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState(false);
  const loadRec = () =>
    void Promise.resolve()
      .then(() => engine.recoveryStatus())
      .then((r) => setRec(r.exists && !unconfirmedCode() ? 'has' : 'none'), () => setRec('unknown'));
  useEffect(loadRec, []);
  if (moving) return <MoveDialog close={() => setMoving(false)} />;
  if (creating) {
    const back = () => {
      setCreating(false);
      loadRec();
    };
    return (
      <Flow>
        <Lazy load={loadCreateCode} pick={(m) => m.CreateCode} onDone={back} onCancel={back} />
      </Flow>
    );
  }
  return (
    <Dialog
      tone="danger"
      icon={<IconLogout />}
      title={t('erase.title')}
      description={t('erase.body')}
      note={rec === 'loading' ? undefined : t(rec === 'has' ? 'erase.warn.has' : rec === 'none' ? 'erase.warn.none' : 'erase.warn.unknown')}
      busy={busy}
      onCancel={close}
    >
      {rec === 'none' && <DialogAction tone="accent" icon={<IconKey />} label={t('erase.createCode')} sub={ss('createSub')} disabled={busy} onClick={() => setCreating(true)} />}
      {connection.value === 'connected' && <DialogAction tone="accent" icon={<IconDevice />} label={t('move.toOther')} sub={ss('moveSub')} disabled={busy} onClick={() => setMoving(true)} />}
      <DialogAction
        tone="danger"
        icon={<IconLogout />}
        label={t(busy ? 'erase.working' : rec === 'none' ? 'erase.anyway' : 'erase.confirm')}
        sub={ss('outSub')}
        disabled={busy || rec === 'loading'}
        onClick={() => {
          if (rec === 'loading') return;
          setBusy(true);
          void eraseThisDevice();
        }}
      />
    </Dialog>
  );
}

function DeleteDialog({ close }: { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'last-admin' | 'offline' | null>(null);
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
    <Dialog tone="danger" icon={<IconTrash />} title={t('acct.delete')} description={t('acct.delete.body')} error={problem ? t(problem === 'offline' ? 'acct.offline' : 'acct.lastAdmin') : null} busy={busy} onCancel={close}>
      <DialogAction tone="danger" icon={<IconTrash />} label={t(busy ? 'acct.working' : 'acct.delete.confirm')} sub={ss('delSub')} disabled={busy} onClick={() => void go()} />
      {problem === 'offline' && (
        <DialogAction
          icon={<IconLogout />}
          label={t('acct.signoutAnyway')}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void signOutKeepingAccount();
          }}
        />
      )}
    </Dialog>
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
  useEffect(() => prefetchIdle(loadRecoverySettings, loadOldDevice, loadCreateCode, ...(admin ? [loadAdminScreen] : [])), [admin]);
  return (
    <Screen title={t('settings.title')} back="/">
      <div class="settings">
        <section class="sg profile" style="--i:0">
          <div class="sg-card profile-card">
            <ProfileHero bg={own?.bg} variant="info">
              <div class="profile-head">
                <PhotoControl size={96} actions />
                <NameField />
                <button
                  type="button"
                  class="profile-fp"
                  aria-label={ss('fpCopy')}
                  title={ss('fpCopy')}
                  onClick={() => void copyText(engine.me.fingerprint).then((ok) => ok && toast(t('common.copied')))}
                >
                  <span class="profile-fp-lab">{ss('fpLabel')}</span>
                  <span class="fp-mono">{fp.split(' ').slice(0, 4).join(' ')}…</span>
                  <IconCopy width={14} height={14} />
                </button>
              </div>
            </ProfileHero>
            <button type="button" class="profile-editbg" aria-label={pb('editBg')} title={pb('editBg')} data-testid="settings-editbg" onClick={() => navigate('/settings/profile-background')}>
              <IconPencil width={18} height={18} />
            </button>
            <button type="button" class="profile-info" aria-label={ph('visible')} title={ph('visible')} data-testid="settings-photo-info" onClick={() => toast(ph('visible'))}>
              <IconInfo width={18} height={18} />
            </button>
          </div>
        </section>
        <Group head={ss('appearance')} i={1}>
          <Row icon={IconPalette} tone="purple" chevron label={th('title')} value={th(theme.value)} onClick={() => navigate('/settings/themes')} />
          <SegRow icon={IconGlobe} tone="blue" label={t('settings.language')}>
            <Segmented value={l} label={t('settings.language')} options={(Object.keys(LANG_NAMES) as Lang[]).map((id) => ({ id, text: LANG_NAMES[id] }))} onPick={(v) => void chooseLang(v)} />
          </SegRow>
          <Row icon={IconPalette} tone="teal" chevron label={pb('row')} sub={own?.bg ? (own.bgShare ? pb('rowShared') : pb('rowLocal')) : pb('rowNone')} onClick={() => navigate('/settings/profile-background')} />
        </Group>
        <Group head={ss('chats')} i={2}>
          <Row icon={IconFolder} tone="orange" chevron label={fs('open')} onClick={() => navigate('/folders')} />
          <MermaidModeRow />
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
        <section class="sg sg-extras" style="--i:4">
          <h4 class="sg-head">{ss('notifCalls')}</h4>
          <div class="sg-card">
            {extra.map((e) => (
              <div key={e.id} class="sg-extra">
                <e.component />
              </div>
            ))}
          </div>
        </section>
        <ActiveInvites i={5} />
        {admin && (
          <Group head={ss('admin')} i={6}>
            <Row icon={IconCrown} tone="purple" chevron label={ss('adminRow')} sub={ss('adminSub')} onClick={() => navigate('/settings/admin')} />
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
