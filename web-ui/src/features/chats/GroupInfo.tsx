import { useState } from 'preact/hooks';
import { avatarSrc, peerAvatarSrc, useOwnProfile } from '../../app/profile';
import { chats, engine } from '../../app/state';
import { chatPath, navigate } from '../../app/router';
import { toast } from '../../app/toast';
import type { MemberView } from '../../engine';
import { plural, t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { PresenceAvatar } from '../../ui/PresenceAvatar';
import { usePresenceText } from '../messages/usePresenceText';
import { IconChevron, IconShield, IconUsers } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import { archiveChat, unarchiveChat } from './archive';
import { ar } from './archiveStrings';
import { openDeleteChatDialog } from './rowMenu';
import { wp } from '../wallpaper/strings';
import { appVersionText } from './appVersion';
import './appver.css';

function memberName(m: MemberView): string {
  return m.self ? t('common.you') : (m.name ?? t('common.unknown'));
}

function TrustBadge({ m }: { m: MemberView }) {
  if (m.self) return null;
  const ok = (m.trust === 'verified' || m.trust === 'vouched') && !m.keyChanged;
  return (
    <span class={`trust ${ok ? 'ok' : m.newMemberPending || m.keyChanged ? 'warn' : ''}`}>
      <IconShield checked={ok} width={16} height={16} />
      {m.keyChanged ? t('safety.changed') : t(`trust.${m.trust}`)}
    </span>
  );
}

export function GroupInfo({ chatId }: { chatId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  const [confirm, setConfirm] = useState<string | null>(null); // 'leave' | userId
  const own = useOwnProfile();
  const peerId = chat && chat.kind === 'direct' && chat.state === 'active' ? chat.members.find((m) => !m.self && !m.left)?.userId : undefined;
  const presence = usePresenceText(peerId);
  const peer = chat && chat.kind === 'direct' ? chat.members.find((m) => !m.self && !m.left) : undefined;
  if (!chat) return <Screen title={t('info.title')} back={chatPath(chatId)}>{null}</Screen>;
  const group = chat.kind === 'group';
  const active = chat.members.filter((m) => !m.left);
  const isAdmin = chat.role === 'admin';
  const title = chat.title ?? t('chats.untitled');

  const guard = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      toast(t('on.err.generic'));
    }
  };

  return (
    <Screen title={t('info.title')} back={chatPath(chatId)}>
      <div class="info-head">
        <PresenceAvatar peerId={peerId} id={chatId} name={title} size={88} src={group ? undefined : peerAvatarSrc(chat.members.find((m) => !m.self && !m.left)?.userId)} />
        <h3>
          <bdi>{title}</bdi>
        </h3>
        <p class="muted">{group ? plural('chat.members', active.length) : presence}</p>
      </div>
      {/* every ACTIVE member of a group may invite (the server enforces it); in a direct chat only the creator, while nobody has joined */}
      {(group || (chat.waitingForJoin && isAdmin)) && chat.state === 'active' && (
        <button type="button" class="btn secondary wide" onClick={() => navigate(`${chatPath(chatId)}/invite`)}>
          <IconUsers />
          {t('info.add')}
        </button>
      )}
      <button type="button" class="btn secondary wide" onClick={() => navigate(`${chatPath(chatId)}/background`)}>
        {wp('row')}
      </button>
      <h4 class="section">{t('info.members')}</h4>
      <ul class="members">
        {active.map((m) => (
          <li key={m.userId} class="member" data-user={m.userId}>
            <button
              type="button"
              class="member-main"
              disabled={m.self}
              onClick={() => navigate(`${chatPath(chatId)}/safety/${encodeURIComponent(m.userId)}`)}
            >
              <Avatar id={m.userId} name={memberName(m)} size={44} src={m.self ? avatarSrc(m.userId, own?.avatar) : peerAvatarSrc(m.userId)} />
              <span class="member-text">
                <span class="member-name">
                  <bdi>{memberName(m)}</bdi>
                  {m.role === 'admin' && group && <span class="tag">{t('info.admin')}</span>}
                </span>
                <TrustBadge m={m} />
                {group && !m.self && <span class="member-app" data-testid="member-app">{appVersionText(m.app)}</span>}
              </span>
              {!m.self && <IconChevron />}
            </button>
            {m.newMemberPending && (
              <button type="button" class="btn primary small" onClick={() => void guard(() => engine.acceptMember(chatId, m.userId))}>
                {t('info.accept')}
              </button>
            )}
            {group && isAdmin && !m.self && chat.state === 'active' && (
              confirm === m.userId ? (
                <span class="confirm">
                  <button type="button" class="btn danger small" onClick={() => void guard(async () => { await engine.removeMember(chatId, m.userId); setConfirm(null); })}>
                    {t('info.remove')}
                  </button>
                  <button type="button" class="btn text small" onClick={() => setConfirm(null)}>
                    {t('common.cancel')}
                  </button>
                </span>
              ) : (
                <button type="button" class="btn text small danger-text" onClick={() => setConfirm(m.userId)}>
                  {t('info.remove')}
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      {!group && peer && <p class="muted info-app" data-testid="info-app">{appVersionText(peer.app)}</p>}
      <div class="leave stack-col">
        {chat.state === 'active' && (
          <button type="button" class="btn secondary wide" onClick={() => void (chat.archived ? unarchiveChat(chatId) : archiveChat(chatId))}>
            {chat.archived ? ar('unarchive') : ar('archive')}
          </button>
        )}
        <button type="button" class="btn danger wide" onClick={(e) => openDeleteChatDialog(chat, e.currentTarget as HTMLElement)}>
          {ar('del')}
        </button>
      </div>
      {chat.state === 'active' && (
        <div class="leave">
          {confirm === 'leave' ? (
            <span class="confirm">
              <button
                type="button"
                class="btn danger"
                onClick={() =>
                  void guard(async () => {
                    await engine.leaveChat(chatId);
                    navigate('/', { replace: true });
                  })
                }
              >
                {t('info.leaveConfirm')}
              </button>
              <button type="button" class="btn text" onClick={() => setConfirm(null)}>
                {t('common.cancel')}
              </button>
            </span>
          ) : (
            <button type="button" class="btn text danger-text" onClick={() => setConfirm('leave')}>
              {t('info.leave')}
            </button>
          )}
        </div>
      )}
    </Screen>
  );
}
