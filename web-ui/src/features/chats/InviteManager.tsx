import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { dateOf } from '../../app/format';
import { chats, engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { ChatInviteView } from '../../engine';
import { t } from '../../i18n';
import { Screen } from '../../ui/Screen';
import { openOverlay } from '../../ui/overlays';
import { InviteActions } from './InviteActions';
import { iv, type InviteStrKey } from './inviteStrings';
import './inviteManager.css';

const linkOf = (code: string): string => `${location.origin}/j#${code}`;

function Confirm({ title, body, yes, close, onYes }: { title: string; body: string; yes: string; close: () => void; onYes: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{title}</h3>
        <p>{body}</p>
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
            {yes}
          </button>
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Admins and the creator of a group: every invite of the chat with its status; copy, deactivate, delete, create. */
export function InviteManager({ chatId }: { chatId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  const allowed = chat?.kind === 'group' && chat.role === 'admin';
  const [items, setItems] = useState<ChatInviteView[] | null>(null);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

  const reload = useCallback(async () => {
    try {
      const r = await engine.listChatInvites(chatId);
      if (!live.current) return;
      setItems(r);
      setError(false);
    } catch {
      if (live.current) setError(true);
    }
  }, [chatId]);
  useEffect(() => {
    if (allowed) void reload();
  }, [allowed, reload]);

  const act = (inv: ChatInviteView, purge: boolean) => async () => {
    try {
      if (purge) await engine.purgeInvite(inv.id);
      else await engine.revokeInvite(inv.id);
      toast(iv(purge ? 'deleted' : 'deactivated'));
    } catch (e) {
      toast((e as { code?: string }).code === 'INVITE_ACTIVE' ? iv('stillActive') : iv('failed'));
    }
    await reload();
  };
  const ask = (inv: ChatInviteView, purge: boolean) =>
    openOverlay({
      id: 'invite-manager-confirm',
      kind: 'dialog',
      label: iv(purge ? 'deleteTitle' : 'deactivateTitle'),
      render: (close) => (
        <Confirm title={iv(purge ? 'deleteTitle' : 'deactivateTitle')} body={iv(purge ? 'deleteBody' : 'deactivateBody')} yes={iv(purge ? 'delete' : 'deactivate')} close={close} onYes={act(inv, purge)} />
      ),
    });

  const create = async () => {
    setCreating(true);
    try {
      await engine.createInvite(chatId);
      await reload();
    } catch {
      toast(t('invite.failed'));
    } finally {
      if (live.current) setCreating(false);
    }
  };

  const nameOf = (userId: string): string => {
    const m = chat?.members.find((x) => x.userId === userId);
    return m?.self ? t('common.you') : (m?.name ?? t('common.unknown'));
  };

  return (
    <Screen title={iv('title')} back={`/c/${encodeURIComponent(chatId)}/info`}>
      {!allowed ? (
        <p class="im-note">{iv('notAdmin')}</p>
      ) : (
        <div class="invite-manager">
          <div class="im-top">
            <button type="button" class="btn primary" disabled={creating} onClick={() => void create()}>
              {creating ? iv('creating') : iv('create')}
            </button>
          </div>
          {error ? (
            <div class="im-note" role="alert">
              <p>{iv('loadFailed')}</p>
              <button type="button" class="btn secondary" onClick={() => void reload()}>
                {iv('retry')}
              </button>
            </div>
          ) : items === null ? null : items.length === 0 ? (
            <p class="im-empty">{iv('empty')}</p>
          ) : (
            <ul class="im-list">
              {items.map((inv) => (
                <li key={inv.id} class="im-row" data-status={inv.status} data-id={inv.id}>
                  <div class="im-head">
                    <span class="im-status" data-status={inv.status}>
                      {iv(inv.status as InviteStrKey)}
                    </span>
                    <span class="im-meta">{iv('uses', { n: inv.uses, max: inv.maxUses })}</span>
                  </div>
                  <div class="im-meta">
                    {inv.status === 'active' || inv.status === 'exhausted' ? iv('expires', { date: dateOf(inv.expiresAt) }) : inv.status === 'expired' ? iv('expiredOn', { date: dateOf(inv.expiresAt) }) : ''}
                  </div>
                  <div class="im-meta">
                    <bdi>{iv('created', { date: dateOf(inv.createdAt), name: nameOf(inv.createdBy) })}</bdi>
                  </div>
                  {inv.status === 'active' && !inv.code && <div class="im-meta">{iv('noLink')}</div>}
                  <div class="im-actions">
                    {inv.status === 'active' && inv.code && <InviteActions link={linkOf(inv.code)} shareIfSupported />}
                    {inv.status === 'active' ? (
                      <button type="button" class="btn text small danger-text" data-act="deactivate" onClick={() => ask(inv, false)}>
                        {iv('deactivate')}
                      </button>
                    ) : (
                      <button type="button" class="btn text small danger-text" data-act="delete" onClick={() => ask(inv, true)}>
                        {iv('delete')}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Screen>
  );
}
