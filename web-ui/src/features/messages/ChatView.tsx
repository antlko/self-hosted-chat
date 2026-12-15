import { useEffect, useRef } from 'preact/hooks';
import { avatarSrc, peerAvatarSrc } from '../../app/profile';
import { chats, connection, engine } from '../../app/state';
import { goBack, navigate, parse, path } from '../../app/router';
import { toast } from '../../app/toast';
import type { ChatSummary } from '../../engine';
import { plural, t } from '../../i18n';
import { IconBack, IconShare, IconShield } from '../../ui/Icons';
import type { VListApi } from '../../ui/VirtualList';
import { headerActions } from '../../ui/extensions';
import { Composer } from '../composer/Composer';
import { openDeleteChatDialog } from '../chats/rowMenu';
import { ar } from '../chats/archiveStrings';
import { isUnreachable } from '../chats/ConnBar';
import { usePresenceText } from './usePresenceText';
import { Lazy } from '../../ui/Lazy';
import { Marquee } from '../../ui/Marquee';
import { PresenceAvatar } from '../../ui/PresenceAvatar';
import { MessageList } from './MessageList';
import { MovedNotice } from './MovedNotice';
import { PendingNotice } from './PendingNotice';
import { clearSelection, isSelecting } from './selection';
import { iv } from '../chats/inviteStrings';

// module-level loaders: Lazy and the chunk cache key on function identity, so a re-mount renders in the same frame
const loadSelectionBar = () => import('./SelectionBar');
const loadPinBar = () => import('../pins/PinBar');
const loadWallpaperLayer = () => import('../wallpaper/Layer');

export function isVerified(chat: ChatSummary): boolean {
  const others = chat.members.filter((m) => !m.self && !m.left);
  return others.length > 0 && others.every((m) => (m.trust === 'verified' || m.trust === 'vouched') && !m.keyChanged);
}

function statusLine(chat: ChatSummary, conn: string, presence = ''): string {
  if (chat.state === 'left') return t('chat.closedLeft');
  if (chat.state === 'removed') return t('chat.closedRemoved');
  // a group that has its first message is a personal chat (notes to self) even with nobody else in it: no "waiting" line any more
  if (chat.waitingForJoin && !(chat.kind === 'group' && chat.lastMessage)) return t('chats.waiting');
  if (isUnreachable()) return t('chat.unreachable'); // 2+ failed attempts in a row: say it instead of an endless "Connecting"
  if (conn === 'waiting') return t('chat.offline');
  if (conn === 'connecting') return t('chat.connecting');
  if (chat.kind === 'group') return plural('chat.members', chat.members.filter((m) => !m.left).length);
  return presence;
}

export function ChatView({ chatId, active }: { chatId: string; active: boolean }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  const conn = connection.value;
  const api = useRef<VListApi | null>(null);

  useEffect(() => {
    if (!active) return;
    engine.setOpenChat(chatId);
    return () => engine.setOpenChat(null);
  }, [chatId, active]);

  useEffect(() => {
    if (!active) clearSelection(chatId); // a chat that is no longer the open one must not keep a selection (and its decrypted views)
    return () => clearSelection(chatId);
  }, [chatId, active]);

  const peer = chat && chat.kind === 'direct' && chat.state === 'active' ? chat.members.find((m) => !m.self && !m.left)?.userId : undefined;
  const presence = usePresenceText(peer, chatId);

  if (!chat) return <div class="chatview" />;
  const title = chat.title ?? t('chats.untitled');
  const others = chat.members.filter((m) => !m.self && !m.left);
  const verified = isVerified(chat);
  const blocked = chat.blockedBy.length > 0;
  const blockedName = chat.members.find((m) => m.userId === chat.blockedBy[0])?.name ?? t('common.unknown');
  const closed = chat.state !== 'active';
  // a direct chat nobody has joined yet: whatever is sent now is never shown to the joiner (no pre-join history), so writing waits for the join.
  // A peer who joined and LEFT leaves a member record behind (members.length > 1): that case is unchanged.
  const awaitingPeer = chat.kind === 'direct' && chat.waitingForJoin && chat.members.every((m) => m.self);

  const acceptAll = async () => {
    try {
      for (const u of chat.blockedBy) await engine.acceptKeyChange(u);
    } catch {
      toast(t('on.err.generic'));
    }
  };

  return (
    <section class="chatview" aria-label={title}>
      {isSelecting(chatId) ? (
        <Lazy load={loadSelectionBar} pick={(m) => m.SelectionBar} chatId={chatId} />
      ) : (
      <header class="bar chat-bar">
        <button type="button" class="icon-btn back" aria-label={t('common.back')} onClick={() => goBack('/')}>
          <IconBack />
        </button>
        <button type="button" class="who" onClick={() => navigate(`/c/${encodeURIComponent(chatId)}/info`)}>
          <PresenceAvatar peerId={peer} id={chatId} name={title} size={40} src={peer ? peerAvatarSrc(peer) : avatarSrc(chatId, chat.avatar, chat.avatarKey)} />
          <span class="who-text">
            <span class="who-title"><bdi>{title}</bdi></span>
            <span class="who-status"><Marquee text={statusLine(chat, conn, presence)} /></span>
          </span>
        </button>
        <div class="header-actions">
          {headerActions.list().map((e) => (
            <e.component key={e.id} chat={chat} />
          ))}
        </div>
        {others.length > 0 && (
          <button
            type="button"
            class={`shield${verified ? ' ok' : ''}`}
            aria-label={verified ? t('chat.verified') : t('chat.unverified')}
            onClick={() => navigate(chat.kind === 'direct' && others[0] ? `/c/${encodeURIComponent(chatId)}/safety/${encodeURIComponent(others[0].userId)}` : `/c/${encodeURIComponent(chatId)}/info`)}
          >
            <IconShield checked={verified} />
            <span class="shield-text">{verified ? t('chat.verified') : t('chat.unverified')}</span>
          </button>
        )}
      </header>
      )}
      <Lazy key="pinbar" load={loadPinBar} pick={(m) => m.PinBar} chatId={chatId} />
      <div class="chat-stage">
      <Lazy load={loadWallpaperLayer} pick={(m) => m.WallpaperLayer} chatId={chatId} />
      <div class="chat-body">
        {chat.state === 'active' || chat.lastMessage ? <MessageList key={chatId} chat={chat} apiRef={api} active={active} /> : <div class="vl" />}
        {chat.waitingForJoin && chat.kind === 'direct' && !closed && parse(path.value).name === 'chat' && (
          <div class="waiting-cta">
            <button type="button" class="btn primary" onClick={() => navigate(`/c/${encodeURIComponent(chatId)}/invite`)}>
              <IconShare />
              {t('invite.title')}
            </button>
          </div>
        )}
      </div>
      {!blocked && <MovedNotice chat={chat} />}
      {!blocked && <PendingNotice chat={chat} />}
      {blocked ? (
        <div class="banner" role="alert">
          <span class="banner-text">{t('chat.keyChanged', { name: blockedName })}</span>
          <button type="button" class="btn primary" onClick={() => void acceptAll()}>
            {t('chat.accept')}
          </button>
        </div>
      ) : closed ? (
        <div class="banner plain closed">
          <span class="banner-text">{chat.state === 'left' ? t('chat.closedLeft') : t('chat.closedRemoved')}</span>
          <button type="button" class="btn danger" onClick={(e) => openDeleteChatDialog(chat, e.currentTarget as HTMLElement)}>
            {ar('del')}
          </button>
        </div>
      ) : awaitingPeer ? (
        <div class="banner plain awaiting-peer" data-testid="awaiting-peer" role="status">
          <span class="banner-text">{iv('waitingDirect')}</span>
        </div>
      ) : (
        <div class="composer-zone">
          <div class="blur-ramp" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
          <Composer key={chatId} chatId={chatId} initialDraft={chat.draft} onSent={() => api.current?.scrollToBottom(true)} focusOnOpen={active && parse(path.value).name === 'chat'} />
        </div>
      )}
      </div>
    </section>
  );
}
