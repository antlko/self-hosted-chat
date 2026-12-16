/** Pinned chats and folder tabs of the chat list. Public Engine methods only; state lives in app/state.ts (folderState, chatTab). */
import { computed } from '@preact/signals';
import { chatTab, chats, engine, folderState } from '../../app/state';
import { toast } from '../../app/toast';
import { MAX_PINS, folderIncludes, tabOrder, type ChatSummary } from '../../engine';
import { mainChats } from './archive';
import { fs } from './foldersStrings';

/** The tab on screen: nothing chosen yet (or a folder that no longer exists) falls back to the first tab. */
export const currentTab = computed(() => {
  const t = chatTab.value;
  if (t === 'all' || folderState.value.folders.some((f) => f.id === t)) return t;
  return tabIds.value[0] ?? 'all';
});
/** Tabs are shown only when the user created at least one folder. */
export const showTabs = computed(() => folderState.value.folders.length > 0);

function pool(tab: string): { list: ChatSummary[]; pins: string[] } {
  const main = mainChats.value;
  const st = folderState.value;
  if (tab === 'all') return { list: main, pins: st.pins };
  const f = st.folders.find((x) => x.id === tab);
  if (!f) return { list: main, pins: st.pins };
  return { list: main.filter((c) => folderIncludes(f, c)), pins: f.pins };
}

/** Tab ids in display order ('all' sits at the user's chosen position, first by default). */
export const tabIds = computed(() => tabOrder({ folders: folderState.value.folders, allIndex: folderState.value.allIndex ?? 0 }));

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
  for (const f of st.folders) out.set(f.id, main.reduce((n, c) => n + (folderIncludes(f, c) ? c.unread : 0), 0));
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

/** Chats of the pinned block of the current tab, in display order (pinned chats that are archived or gone are not in it). */
export const shownPins = computed(() => {
  const pins = pinnedIds.value;
  return tabChats.value.filter((c) => pins.has(c.chatId)).map((c) => c.chatId);
});

/** Moves one pinned chat of the current tab to `to` (index among the pins) and persists the order. */
export async function movePinned(chatId: string, to: number): Promise<void> {
  const pins = shownPins.peek();
  const from = pins.indexOf(chatId);
  if (from < 0 || to < 0 || to >= pins.length || to === from) return;
  const next = [...pins];
  next.splice(to, 0, ...next.splice(from, 1));
  await reorderPinned(next);
}

/** Persists a new display order of the pinned chats of the current tab (drag and drop, keyboard, menu). */
export async function reorderPinned(order: string[]): Promise<void> {
  try {
    await engine.reorderPinnedChats(order, folderArg());
  } catch {
    toast(fs('errFailed'));
  }
}

