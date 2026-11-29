/** Archive helpers shared by the list, the drawer, the Archive screen and the chat screens. Public Engine methods only. */
import { computed } from '@preact/signals';
import { navigate, parse, path } from '../../app/router';
import { chats, engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { ChatSummary } from '../../engine';
import { ar } from './archiveStrings';

/** Closed chats (left / removed) are always listed under Archive; active chats only when the user archived them. */
export const inArchive = (c: ChatSummary): boolean => c.state !== 'active' || c.archived;

export const mainChats = computed(() => chats.value.filter((c) => !inArchive(c)));
export const archivedChats = computed(() => chats.value.filter(inArchive));
export const archivedUnread = computed(() => archivedChats.value.reduce((n, c) => n + c.unread, 0));

/** The chat (or one of its screens: info, invite, safety) is on screen right now: go home without leaving a stale history entry. */
export function leaveRouteOf(chatId: string): void {
  const r = parse(path.value);
  if ('chatId' in r && r.chatId === chatId) navigate('/', { replace: true });
}

export async function archiveChat(chatId: string): Promise<void> {
  try {
    await engine.archiveChat(chatId);
    leaveRouteOf(chatId);
    toast(ar('archivedToast'));
  } catch {
    toast(ar('errArchive'));
  }
}

export async function unarchiveChat(chatId: string): Promise<void> {
  try {
    await engine.unarchiveChat(chatId);
  } catch {
    toast(ar('errArchive'));
  }
}
