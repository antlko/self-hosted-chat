import { describe, expect, it } from 'vitest';
import type { ChatSummary } from '../engine';
import { lockCleanup, mergeChats } from './state';

const row = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({ chatId: id, kind: 'direct', state: 'active', name: null, title: 'T' + id, role: 'member', unread: 0, lastActivityTs: 1, lastMessage: null, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false, ...over });
/** A row whose `title` read is counted: chatSig reads it once per signature. */
const counted = (id: string): { c: ChatSummary; reads: () => number } => {
  let n = 0;
  const c = row(id);
  Object.defineProperty(c, 'title', { get: () => (n++, 'T'), enumerable: true });
  return { c, reads: () => n };
};

describe('mergeChats', () => {
  it('the same engine objects: no signature is rebuilt and the very same array comes back (the list signal does not fire)', () => {
    lockCleanup();
    const rows = Array.from({ length: 50 }, (_, i) => counted('c' + i));
    const first = mergeChats([], rows.map((r) => r.c));
    expect(rows.every((r) => r.reads() === 1)).toBe(true);
    const again = mergeChats(first, rows.map((r) => r.c));
    expect(again).toBe(first);
    expect(rows.every((r) => r.reads() === 1)).toBe(true);
  });

  it('only the changed row gets a new signature and a new object; the others keep theirs; an equal-looking new object keeps the old one', () => {
    lockCleanup();
    const a = row('a');
    const b = row('b');
    const first = mergeChats([], [a, b]);
    const b2 = row('b', { unread: 3 });
    const next = mergeChats(first, [a, b2]);
    expect(next[0]).toBe(a);
    expect(next[1]).toBe(b2);
    expect(next).not.toBe(first);
    const same = mergeChats(next, [a, row('b', { unread: 3 })]); // equal content, new object: the old row stays
    expect(same[1]).toBe(b2);
    expect(same).toBe(next);
    // the engine object seen last time is remembered: it is not re-signed on the next flush either
    const c2 = row('b', { unread: 3 });
    const m1 = mergeChats(next, [a, c2]);
    const m2 = mergeChats(m1, [a, c2]);
    expect(m2).toBe(m1);
  });

  it('reordering or a removed row gives a new array', () => {
    lockCleanup();
    const a = row('a');
    const b = row('b');
    const first = mergeChats([], [a, b]);
    expect(mergeChats(first, [b, a])).toEqual([b, a]);
    expect(mergeChats(first, [a])).toEqual([a]);
  });
});
