import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { chats, engine } from '../../app/state';
import { dateOf } from '../../app/format';
import { toast } from '../../app/toast';
import type { InviteLinkView } from '../../engine';
import { t } from '../../i18n';
import { openOverlay } from '../../ui/overlays';
import { InviteActions } from '../chats/InviteActions';
import { Group } from './ui';

const linkOf = (code: string): string => `${location.origin}/j#${code}`;

function ConfirmDelete({ close, onYes }: { close: () => void; onYes: () => Promise<void> }) {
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
        <h3>{t('invites.delete.title')}</h3>
        <p>{t('invites.delete.body')}</p>
        <div class="stack">
          <button
            type="button"
            class="btn danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onYes().finally(close);
            }}
          >
            {t('invites.delete')}
          </button>
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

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
      <ul class="link-list">
        {items.map((inv) => (
          <li key={inv.id} class="link-row">
            <div>
              <div class="link-what">
                <bdi>{what(inv)}</bdi>
              </div>
              <div class="link-meta">
                {t('invites.until', { date: dateOf(inv.expiresAt) })} · {t('invites.used', { n: inv.uses, max: inv.maxUses })}
              </div>
            </div>
            <div class="link-actions">
              {inv.code && <InviteActions link={linkOf(inv.code)} shareIfSupported />}
              <button
                type="button"
                class="btn text small danger-text"
                onClick={() => openOverlay({ id: 'delete-invite', kind: 'dialog', label: t('invites.delete.title'), render: (close) => <ConfirmDelete close={close} onYes={remove(inv)} /> })}
              >
                {t('invites.delete')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Group>
  );
}
