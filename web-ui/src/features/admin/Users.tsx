import { useEffect, useMemo, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { Group } from '../settings/ui';
import { api } from './api';
import { ad } from './strings';

export interface User {
  id: string;
  role: string;
  label?: string;
  disabledAt?: string | null;
  deletedAt?: string | null;
  lastSeenDay?: string | null;
}

/** All accounts with a search box and enable/disable. The server shows an admin label only; chat names never reach it. */
export function Users() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => api<{ users: User[] }>('GET', '/api/admin/users').then((r) => setUsers(r.users), () => toast(t('admin.failed')));
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (u: User) => {
    setBusy(u.id);
    try {
      await api('PUT', `/api/admin/users/${u.id}`, { disabled: !u.disabledAt });
      await load();
    } catch {
      toast(t('admin.failed'));
    } finally {
      setBusy(null);
    }
  };

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (users ?? []).filter((u) => !n || (u.label ?? '').toLowerCase().includes(n) || u.id.toLowerCase().startsWith(n));
  }, [users, q]);
  const off = (users ?? []).filter((u) => u.disabledAt).length;

  return (
    <>
      <Group head={ad('users')} i={0} foot={users ? ad('countLine', { a: users.length - off, d: off }) : undefined}>
        <div class="ad-search">
          <input class="input" type="search" value={q} placeholder={ad('searchHint')} aria-label={ad('search')} onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} />
        </div>
        <ul class="members ad-users">
          {shown.map((u) => {
            const self = u.id === engine.me.userId;
            return (
              <li key={u.id} class="member">
                <span class="member-main static">
                  <Avatar id={u.id} name={u.label || u.id.slice(0, 2)} size={40} />
                  <span class="member-text">
                    <span class="member-name">
                      <span class="ellipsis">{self ? t('admin.you') : u.label || u.id.slice(0, 8)}</span>
                      {u.role === 'admin' && <span class="tag">{t('info.admin')}</span>}
                    </span>
                    {u.deletedAt ? (
                      <span class="muted">{t('admin.deleted')}</span>
                    ) : (
                      <span class="muted">
                        {u.disabledAt ? t('admin.disabled') : ''}
                        {u.disabledAt && u.lastSeenDay ? ' · ' : ''}
                        {u.lastSeenDay ? ad('lastSeen', { d: u.lastSeenDay }) : ''}
                      </span>
                    )}
                  </span>
                </span>
                {!self && !u.deletedAt && (
                  <button type="button" class="btn text small" disabled={busy === u.id} onClick={() => void toggle(u)}>
                    {u.disabledAt ? t('admin.enable') : t('admin.disable')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {users && !shown.length && <p class="ad-note">{ad('noUsers')}</p>}
      </Group>
    </>
  );
}
