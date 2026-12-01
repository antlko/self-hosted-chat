/**
 * Selection mode ("select messages to delete or forward in a batch"). One chat at a time; the state holds message views (decrypted content),
 * so it is dropped on lock, on chat switch and when the selected messages disappear. See docs/UX.md "Message actions".
 */
import { signal } from '@preact/signals';
import { onLock } from '../../app/lockCleanup';
import { toast } from '../../app/toast';
import type { MessageView } from '../../engine';
import { ms } from './strings';

/** The engine deletes at most 50 ids per call. */
export const SELECT_MAX = 50;

export interface Selection {
  chatId: string;
  /** clientMsgId -> view (as of the last update). */
  items: Map<string, MessageView>;
  /** Last toggled message: start of a shift-click range. */
  anchor: string | null;
}
let startedAt = -1e9;
/** The click that ends the long press which started the mode must not toggle the message off again. */
export const justStarted = (): boolean => performance.now() - startedAt < 400;
export const selection = signal<Selection | null>(null);
onLock(() => (selection.value = null));

export const isSelecting = (chatId: string): boolean => selection.value?.chatId === chatId;
export const isPicked = (cmid: string): boolean => selection.value?.items.has(cmid) ?? false;
/** Selected messages in ascending order (the order in which they are forwarded). */
export const pickedList = (): MessageView[] => [...(selection.peek()?.items.values() ?? [])].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.ts - b.ts);

export function clearSelection(chatId?: string): void {
  if (chatId !== undefined && selection.peek()?.chatId !== chatId) return;
  if (selection.peek()) selection.value = null;
}

/** Enters selection mode with `msg` selected (replaces a selection of another chat). */
export function startSelect(msg: MessageView, fromLongPress = false): void {
  if (fromLongPress) startedAt = performance.now();
  selection.value = { chatId: msg.chatId, items: new Map([[msg.clientMsgId, msg]]), anchor: msg.clientMsgId };
}

function put(cur: Selection, msgs: MessageView[], on: boolean): Selection | null {
  const items = new Map(cur.items);
  for (const m of msgs) {
    if (!on) items.delete(m.clientMsgId);
    else if (!items.has(m.clientMsgId)) {
      if (items.size >= SELECT_MAX) {
        toast(ms('selLimit', { n: SELECT_MAX }));
        break;
      }
      items.set(m.clientMsgId, m);
    }
  }
  return { ...cur, items, anchor: msgs[msgs.length - 1]?.clientMsgId ?? cur.anchor };
}

/** Toggles one message; with `range` (shift-click) selects everything between the last toggled message and this one, taken from `ordered`. */
export function toggleSelect(msg: MessageView, opts: { range?: boolean; ordered?: MessageView[] } = {}): void {
  const cur = selection.peek();
  if (!cur || cur.chatId !== msg.chatId) return;
  if (opts.range && opts.ordered && cur.anchor) {
    const a = opts.ordered.findIndex((m) => m.clientMsgId === cur.anchor);
    const b = opts.ordered.findIndex((m) => m.clientMsgId === msg.clientMsgId);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      selection.value = put(cur, opts.ordered.slice(lo, hi + 1), true);
      return;
    }
  }
  selection.value = put(cur, [msg], !cur.items.has(msg.clientMsgId));
}

/** Drops selected messages that are no longer in `live` (deleted, removed); leaves the mode when none is left. */
export function pruneSelection(chatId: string, live: MessageView[]): void {
  const cur = selection.peek();
  if (!cur || cur.chatId !== chatId) return;
  const alive = new Map(live.filter((m) => !m.deleted).map((m) => [m.clientMsgId, m] as const));
  const items = new Map<string, MessageView>();
  for (const [id, old] of cur.items) {
    const m = alive.get(id);
    if (m) items.set(id, m.seq !== null ? m : old);
  }
  if (items.size === cur.items.size && [...items].every(([id, m]) => cur.items.get(id) === m)) return;
  selection.value = items.size ? { ...cur, items } : null;
}
