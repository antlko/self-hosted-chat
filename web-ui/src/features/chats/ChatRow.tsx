import { chatPath, navigate } from '../../app/router';
import { listTime } from '../../app/format';
import { avatarSrc } from '../../app/profile';
import type { ChatSummary } from '../../engine';
import { t } from '../../i18n';
import { IconPin } from '../../ui/Icons';
import { PresenceAvatar } from '../../ui/PresenceAvatar';
import { memo } from '../../ui/memo';
import { chatColorOf } from '../colors/state';
import { Ticks } from '../messages/Ticks';
import { ms } from '../messages/strings';
import { fs } from './foldersStrings';
import { useRowGestures } from './rowMenu';

export interface RowProps {
  chat: ChatSummary;
  selected: boolean;
  locale: string;
  /** Avatar-only rail: the name is the accessible name and the tooltip. */
  rail?: boolean;
  /** Pinned in the tab on screen: a small pin shows where the unread badge would be. */
  pinned?: boolean;
}

/** A group stops "waiting for someone to join" once its first message exists (it is then a personal chat). */
export const stillWaiting = (c: ChatSummary): boolean => c.waitingForJoin && !(c.kind === 'group' && c.lastMessage);

export function previewOf(c: ChatSummary): string {
  if (stillWaiting(c)) return t('chats.waiting');
  const lm = c.lastMessage;
  if (!lm) return '';
  if (lm.kind === 'call') return t('msg.call');
  if (lm.kind === 'wallpaper') return t(lm.outgoing ? 'msg.wallpaperMine' : 'msg.wallpaper');
  if (lm.kind === 'gphoto') return t(lm.outgoing ? 'msg.gphotoMine' : 'msg.gphoto');
  if (lm.kind === 'xfer') return t('msg.xfer', { name: lm.preview });
  if (lm.kind === 'photo') return lm.preview || t('msg.photo');
  if (lm.kind === 'voice') return `\u{1F3A4} ${t('msg.voice')}${lm.preview ? ` ${lm.preview}` : ''}`;
  if (lm.kind === 'todo' || lm.kind === 'poll' || lm.kind === 'article' || lm.kind === 'vnote') return `${t(`msg.${lm.kind}`)}${lm.preview ? `: ${lm.preview}` : ''}`;
  return lm.preview;
}

/**
 * The preview line as parts: a media-type `label` (drawn in the accent colour, like Telegram) and the muted `text` after it.
 * Photo / file / voice message / direct transfer carry a label; text and service lines (call, background, group photo) are plain `text`.
 */
export function previewParts(c: ChatSummary): { label: string; text: string } {
  const lm = c.lastMessage;
  if (stillWaiting(c) || !lm) return { label: '', text: previewOf(c) };
  if (lm.kind === 'photo') return { label: t('msg.photo'), text: lm.preview };
  if (lm.kind === 'file') return { label: ms('file'), text: lm.preview };
  if (lm.kind === 'voice') return { label: t('msg.voice'), text: lm.preview };
  if (lm.kind === 'todo' || lm.kind === 'poll' || lm.kind === 'article' || lm.kind === 'vnote') return { label: t(`msg.${lm.kind}`), text: lm.preview };
  return { label: '', text: previewOf(c) };
}

function RowView({ chat, selected, rail, pinned }: RowProps) {
  const title = chat.title ?? t('chats.untitled');
  const peer = chat.kind === 'direct' ? chat.members.find((m) => !m.self && !m.left) : undefined;
  const lm = chat.lastMessage;
  const preview = previewParts(chat);
  const showDraft = !!chat.draft && !selected && !stillWaiting(chat);
  const gestures = useRowGestures(chat);
  const cc = chatColorOf(chat.chatId); // this device's colour for the chat (features/colors); '' = none
  const badge = chat.unread > 0 && (
    <span class="badge" aria-label={String(chat.unread)}>
      {chat.unread > 99 ? '99+' : chat.unread}
    </span>
  );
  return (
    <a class={`row${rail ? ' rail-row' : ''}${selected ? ' selected' : ''}`} href={chatPath(chat.chatId)} aria-current={selected ? 'page' : undefined} aria-label={rail ? (chat.unread ? `${title}, ${t('chat.unread')}: ${chat.unread}` : title) : undefined} title={rail ? title : undefined} data-chat={chat.chatId} data-cc={cc || undefined} aria-keyshortcuts={pinned ? 'Alt+ArrowUp Alt+ArrowDown' : undefined} {...gestures}>
      <PresenceAvatar peerId={peer?.userId} id={chat.chatId} name={title} src={avatarSrc(peer ? peer.userId : chat.chatId, chat.avatar, chat.avatarKey)} />
      {rail ? badge : <span class="row-main">
        <span class="row-top">
          <span class="row-title"><bdi>{title}</bdi></span>
          <span class="row-meta">
            {lm?.outgoing && lm.status && !chat.waitingForJoin && <Ticks status={lm.status} />}
            <time>{listTime(chat.lastActivityTs)}</time>
          </span>
        </span>
        <span class="row-bottom">
          <span class="row-preview">
            {showDraft ? (
              <>
                <span class="draft">{t('chats.draft')}: </span>
                {chat.draft.slice(0, 80)}
              </>
            ) : (
              <bdi>
                {preview.label && <span class="pv-label">{preview.label}</span>}
                {preview.label && preview.text ? ' ' : ''}
                {preview.text}
              </bdi>
            )}
          </span>
          {badge}
          {!badge && pinned && <IconPin class="row-pin" aria-label={fs('pinned')} role="img" />}
        </span>
      </span>}
    </a>
  );
}

export const ChatRow = memo(RowView, (a, b) => a.chat === b.chat && a.selected === b.selected && a.locale === b.locale && a.rail === b.rail && a.pinned === b.pinned);

export function onRowClick(e: MouseEvent): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-chat]');
  if (!a) return;
  e.preventDefault();
  navigate(chatPath(a.dataset.chat!));
}
