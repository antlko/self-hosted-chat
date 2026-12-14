/** Pinned chats and folder tabs of the chat list. Public Engine methods only; state lives in app/state.ts (folderState, chatTab). */
import { computed } from '@preact/signals';
import { chatTab, chats, engine, folderState } from '../../app/state';
import { toast } from '../../app/toast';
import { MAX_PINS, type ChatSummary } from '../../engine';
import { mainChats } from './archive';
import { fs } from './foldersStrings';

/** The tab on screen: a folder that no longer exists falls back to "All". */
export const currentTab = computed(() => (folderState.value.folders.some((f) => f.id === chatTab.value) ? chatTab.value : 'all'));
/** Tabs are shown only when the user created at least one folder. */
export const showTabs = computed(() => folderState.value.folders.length > 0);

function pool(tab: string): { list: ChatSummary[]; pins: string[] } {
  const main = mainChats.value;
  const st = folderState.value;
  if (tab === 'all') return { list: main, pins: st.pins };
  const f = st.folders.find((x) => x.id === tab);
  if (!f) return { list: main, pins: st.pins };
  const set = new Set(f.chatIds);
  return { list: main.filter((c) => set.has(c.chatId)), pins: f.pins };
}

/** Chats of the current tab: pinned first (newest pin first), then the rest in the list's own order. */
export const tabChats = computed(() => {
  const { list, pins } = pool(currentTab.value);
  if (!pins.length) return list;
  const byId = new Map(list.map((c) => [c.chatId, c] as const));
  const top = pins.map((id) => byId.get(id)).filter((c): c is ChatSummary => !!c);
  const set = new Set(top.map((c) => c.chatId));
  return [...top, ...list.filter((c) => !set.has(c.chatId))];
});
export const pinnedIds = computed(() => new Set(pool(currentTab.value).pins));

/** Unread chats' messages of a tab (main list only; archived chats are counted in the Archive). */
export const tabUnread = computed(() => {
  void chats.value;
  const out = new Map<string, number>();
  const st = folderState.value;
  const main = mainChats.value;
  out.set('all', main.reduce((n, c) => n + c.unread, 0));
  for (const f of st.folders) {
    const set = new Set(f.chatIds);
    out.set(f.id, main.reduce((n, c) => n + (set.has(c.chatId) ? c.unread : 0), 0));
  }
  return out;
});

const folderArg = (): string | null => (currentTab.peek() === 'all' ? null : currentTab.peek());

export async function pinChatHere(chatId: string): Promise<void> {
  if (pinnedIds.peek().size >= MAX_PINS) {
    toast(fs('maxPins'));
    return;
  }
  try {
    await engine.pinChat(chatId, folderArg());
  } catch {
    toast(fs('errFailed'));
  }
}

export async function unpinChatHere(chatId: string): Promise<void> {
  try {
    await engine.unpinChat(chatId, folderArg());
  } catch {
    toast(fs('errFailed'));
  }
}
