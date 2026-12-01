import { useEffect, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { Qr } from '../../ui/Qr';
import { InviteActions } from '../chats/InviteActions';

type Mode = 'invite' | 'open' | 'closed';
interface User {
  id: string;
  role: string;
  label?: string;
  disabledAt?: string | null;
  deletedAt?: string | null;
  lastSeenDay?: string | null;
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(String(res.status));
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Server-admin section: registration mode, users, registration invites. REST only (the engine does not wrap it). */
export function Admin() {
  const [mode, setMode] = useState<Mode | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [askRestore, setAskRestore] = useState<string | null>(null);
  const [restore, setRestore] = useState<{ userId: string; link: string } | null>(null);

  const loadUsers = () => api<{ users: User[] }>('GET', '/api/admin/users').then((r) => setUsers(r.users), () => toast(t('admin.failed')));
  useEffect(() => {
    api<{ mode: Mode }>('GET', '/api/admin/registration').then((r) => setMode(r.mode), () => toast(t('admin.failed')));
    void loadUsers();
  }, []);

  const pick = (m: Mode) => {
    const prev = mode;
    setMode(m);
    api('PUT', '/api/admin/registration', { mode: m }).catch(() => {
      setMode(prev);
      toast(t('admin.failed'));
    });
  };
  const toggle = (u: User) => {
    api('PUT', `/api/admin/users/${u.id}`, { disabled: !u.disabledAt }).then(loadUsers, () => toast(t('admin.failed')));
  };
  const invite = async () => {
    try {
      const { code } = await engine.createRegistrationInvite({ maxUses: 1 }); // 30 days; the link is kept sealed so Settings can list it
      setLink(`${location.origin}/j#${code}`);
    } catch {
      toast(t('admin.failed'));
    }
  };

  const issueRestore = async (u: User) => {
    setAskRestore(null);
    try {
      const r = await api<{ token: string }>('POST', `/api/admin/users/${u.id}/restore`);
      setRestore({ userId: u.id, link: `${location.origin}/r#${r.token}` });
    } catch {
      toast(t('admin.restore.failed'));
    }
  };

  const modes: Mode[] = ['invite', 'open', 'closed'];
  return (
    <>
      <section>
        <h4 class="section">{t('admin.registration')}</h4>
        <div class="segmented" role="radiogroup" aria-label={t('admin.registration')}>
          {modes.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={m === mode} class={m === mode ? 'on' : ''} onClick={() => pick(m)}>
              {t(`admin.mode.${m}`)}
            </button>
          ))}
        </div>
      </section>
      <section>
        <button type="button" class="btn secondary" onClick={() => void invite()}>
          {t('admin.invite')}
        </button>
        {link && (
          <div class="invite">
            <Qr text={link} />
            <InviteActions link={link} />
          </div>
        )}
      </section>
      <section>
        <h4 class="section">{t('admin.users')}</h4>
        <ul class="members">
          {users.map((u) => {
            const self = u.id === engine.me.userId;
            return (
              <li key={u.id} class="member restore-row">
                <span class="member-main static">
                  <Avatar id={u.id} name={u.label || u.id.slice(0, 2)} size={40} />
                  <span class="member-text">
                    <span class="member-name">
                      {self ? t('admin.you') : (u.label || u.id.slice(0, 8))}
                      {u.role === 'admin' && <span class="tag">{t('info.admin')}</span>}
                    </span>
                    {u.deletedAt ? <span class="muted">{t('admin.deleted')}</span> : u.disabledAt && <span class="muted">{t('admin.disabled')}</span>}
                  </span>
                </span>
                {!self && !u.deletedAt && (
                  <button type="button" class="btn text small" onClick={() => toggle(u)}>
                    {u.disabledAt ? t('admin.enable') : t('admin.disable')}
                  </button>
                )}
                {!self && !u.deletedAt && !u.disabledAt && (
                  <button type="button" class="btn text small" onClick={() => { setRestore(null); setAskRestore(u.id); }}>
                    {t('admin.restore')}
                  </button>
                )}
                {askRestore === u.id && (
                  <div class="stack restore-box" role="group" aria-label={t('admin.restore.title')}>
                    <p>{t('admin.restore.ask')}</p>
                    <button type="button" class="btn danger small" onClick={() => void issueRestore(u)}>
                      {t('admin.restore.yes')}
                    </button>
                    <button type="button" class="btn text small" onClick={() => setAskRestore(null)}>
                      {t('common.cancel')}
                    </button>
                  </div>
                )}
                {restore?.userId === u.id && (
                  <div class="stack restore-box" role="group" aria-label={t('admin.restore.title')}>
                    <p class="restore-link" dir="ltr">
                      {restore.link}
                    </p>
                    <InviteActions link={restore.link} />
                    <p class="set-hint">{t('admin.restore.note')}</p>
                    <button type="button" class="btn text small" onClick={() => setRestore(null)}>
                      {t('common.close')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
