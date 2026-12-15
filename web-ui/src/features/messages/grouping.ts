import type { MessageView } from '../../engine';
import { dayKey } from '../../app/format';

export type Item =
  | { t: 'date'; key: string; ts: number }
  | { t: 'unread'; key: string }
  | { t: 'msg'; key: string; msg: MessageView; first: boolean; last: boolean };

const HIDDEN = new Set(['meta', 'profile', 'member_add']);
const GROUP_GAP_MS = 5 * 60 * 1000;

/** Rendering key: own messages keep the clientMsgId key across the pending -> sequenced transition (no remount flicker). */
export function viewKey(m: MessageView, seen: Set<string>): string {
  if (m.outgoing && !seen.has(`o:${m.clientMsgId}`)) {
    seen.add(`o:${m.clientMsgId}`);
    return `o:${m.clientMsgId}`;
  }
  return m.key;
}

/** A `pin` row that is drawn: a stored pin (not an unpin). */
const isPinLine = (m: MessageView): boolean => m.seq !== null && (m.body as { on?: unknown } | null)?.on === true;

export function isVisibleKind(m: MessageView): boolean {
  return !m.deleted && !HIDDEN.has(m.kind); // a deleted message leaves no tombstone
}

/**
 * Messages (ascending) -> list items: date separators, optional "unread" divider before `unreadKeyIdx`'s message, and
 * first/last flags for consecutive messages from the same sender (bubble tails).
 */
export function buildItems(messages: MessageView[], opts: { unreadFromKey?: string | null; direct?: boolean } = {}): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>();
  let prev: { m: MessageView; item: Extract<Item, { t: 'msg' }> } | null = null;
  let day = '';
  for (const m of messages) {
    if (!isVisibleKind(m) || (m.kind === 'wallpaper' && opts.direct === false)) continue; // a shared background change exists in direct chats only
    if (m.kind === 'pin' && !isPinLine(m)) continue; // an unpin row (and a pin row not stored yet) draws nothing
    const k = viewKey(m, seen);
    const d = dayKey(m.ts);
    if (d !== day) {
      day = d;
      out.push({ t: 'date', key: `d:${d}`, ts: m.ts });
      prev = null;
    }
    if (opts.unreadFromKey && m.key === opts.unreadFromKey) {
      out.push({ t: 'unread', key: 'unread' });
      prev = null;
    }
    const svc = m.kind === 'wallpaper' || m.kind === 'pin' || m.kind === 'gphoto'; // service line: neither joins the previous bubble nor lets the next one join it
    const joins = !svc && prev && prev.m.senderUserId === m.senderUserId && prev.m.outgoing === m.outgoing && m.ts - prev.m.ts < GROUP_GAP_MS;
    const item: Extract<Item, { t: 'msg' }> = { t: 'msg', key: k, msg: m, first: !joins, last: true };
    if (joins && prev) prev.item.last = false;
    out.push(item);
    prev = svc ? null : { m, item };
  }
  return out;
}
