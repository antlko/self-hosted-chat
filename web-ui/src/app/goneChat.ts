import { useEffect } from 'preact/hooks';
import { navigate, path } from './router';
import { chats, goneChats } from './state';

/**
 * A chat deleted on this device: leave its screens (chat, info, invite, safety) at once, with replace (no stale history entry).
 * Re-checked after every history change, because closing the confirmation dialog pops a history entry that can put the URL back.
 */
export function useLeaveDeletedChat(chatId: string | null): void {
  const here = path.value;
  const list = chats.value;
  useEffect(() => {
    if (chatId && goneChats.has(chatId) && !list.some((c) => c.chatId === chatId)) navigate('/', { replace: true });
  }, [chatId, here, list]);
}
