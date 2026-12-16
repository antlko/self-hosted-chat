import { useCallback, useEffect, useState } from 'preact/hooks';
import { chats, engine } from '../../app/state';
import { dateOf } from '../../app/format';
import { toast } from '../../app/toast';
import type { InviteLinkView } from '../../engine';
import { t } from '../../i18n';
import { openConfirm } from '../../ui/confirm';
import { IconTrash } from '../../ui/Icons';
import { InviteActions } from '../chats/InviteActions';
import { Group } from './ui';

const linkOf = (code: string): string => `${location.origin}/j#${code}`;

/** "Active invite links": the account's live invites (chat + registration), each deletable; Copy/Share only when this device kept the link. Hidden when empty. */
export function ActiveInvites({ i }: { i?: number }) {
  const [items, setItems] = useState<InviteLinkView[]>([]);
  const reload = useCallback(
    () => engine.listInvites().then(setItems, () => undefined), // offline / failed: keep what we have (nothing = section stays hidden)
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const remove = (inv: InviteLinkView) => async () => {
    try {
      await engine.revokeInvite(inv.id);
      setItems((x) => x.filter((i) => i.id !== inv.id));
      toast(t('invites.deleted'));
    } catch {
      toast(t('invites.failed'));
    }
    await reload();
  };

  if (!items.length) return null;
  const what = (inv: InviteLinkView): string => {
    if (inv.kind === 'registration') return t('invites.registration');
    const c = chats.value.find((x) => x.chatId === inv.chatId);
    return c?.title ?? c?.name ?? t('chats.untitled');
  };
  return (
    <Group head={t('settings.invites')} i={i}>
      <ul class="link-list" role="list">
        {items.map((inv) => (
          <li key={inv.id} class="link-row">
            <div class="link-main">
              <div class="link-what">
                <bdi>{what(inv)}</bdi>
              </div>
              <div class="link-meta">
                {t('invites.until', { date: dateOf(inv.expiresAt) })} · {t('invites.used', { n: inv.uses, max: inv.maxUses })}
              </div>
            </div>
            <button
              type="button"
              class="icon-btn link-del"
              aria-label={t('invites.delete')}
              title={t('invites.delete')}
              onClick={(e) =>
                openConfirm({ id: 'delete-invite', title: t('invites.delete.title'), description: t('invites.delete.body'), action: t('invites.delete'), run: remove(inv), opener: e.currentTarget })
              }
            >
              <IconTrash width={18} height={18} />
            </button>
            {inv.code && (
              <div class="link-actions">
                <InviteActions link={linkOf(inv.code)} shareIfSupported />
              </div>
            )}
          </li>
        ))}
      </ul>
    </Group>
  );
}
