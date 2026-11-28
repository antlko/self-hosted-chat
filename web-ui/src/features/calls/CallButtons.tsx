import type { ChatSummary } from '../../engine';
import { callsAvailable, inCall } from './host';
import { IconPhone, IconVideo } from './icons';
import { ct } from './strings';
import { startCall } from './loader';

/** Header buttons of a direct chat. Groups, closed chats and unverified-key-change chats get none. */
export function CallButtons({ chat }: { chat: ChatSummary }) {
  if (!callsAvailable.value || chat.kind !== 'direct' || chat.state !== 'active' || chat.blockedBy.length > 0) return null;
  const peer = chat.members.find((m) => !m.self && !m.left);
  if (!peer) return null;
  const busy = inCall.value;
  return (
    <>
      <button type="button" class="icon-btn" aria-label={ct('audio')} disabled={busy} onClick={() => void startCall(chat.chatId, peer.userId, false)}>
        <IconPhone />
      </button>
      <button type="button" class="icon-btn" aria-label={ct('video')} disabled={busy} onClick={() => void startCall(chat.chatId, peer.userId, true)}>
        <IconVideo />
      </button>
    </>
  );
}
