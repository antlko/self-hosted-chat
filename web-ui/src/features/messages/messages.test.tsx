import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import type { MessageView } from '../../engine';
import { mergeLatest } from './MessageList';
import { Ticks } from './Ticks';
import { buildItems } from './grouping';
import { linkify } from './linkify';

const msg = (seq: number, ts: number, over: Partial<MessageView> = {}): MessageView => ({
  key: `c:${seq}`, chatId: 'c', seq, clientMsgId: `id${seq}`, senderUserId: 'u1', outgoing: false, ts, kind: 'text', body: { v: 1, t: 'text', text: `m${seq}` } as never, state: 'ok', ...over,
});

describe('Ticks', () => {
  for (const s of ['pending', 'sent', 'delivered', 'read', 'failed'] as const) {
    it(`renders ${s}`, () => {
      const { container } = render(<Ticks status={s} />);
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('data-status')).toBe(s);
      expect(svg.getAttribute('aria-label')).toBeTruthy();
      expect(svg.querySelectorAll('path').length).toBe(s === 'sent' ? 1 : s === 'delivered' || s === 'read' ? 2 : s === 'failed' ? 1 : 1);
      expect(svg.classList.contains(`tick-${s}`)).toBe(true);
    });
  }
});

describe('date separators and grouping', () => {
  const d1 = new Date(2026, 2, 1, 10, 0).getTime();
  const d2 = new Date(2026, 2, 2, 9, 0).getTime();
  it('inserts one separator per day and groups consecutive messages of one sender', () => {
    const items = buildItems([msg(1, d1), msg(2, d1 + 60_000), msg(3, d1 + 120_000, { senderUserId: 'u2' }), msg(4, d2)]);
    expect(items.map((i) => i.t)).toEqual(['date', 'msg', 'msg', 'msg', 'date', 'msg']);
    const m = items.filter((i) => i.t === 'msg') as Extract<(typeof items)[number], { t: 'msg' }>[];
    expect([m[0]!.first, m[0]!.last, m[1]!.first, m[1]!.last]).toEqual([true, false, false, true]);
    expect(m[2]!.first).toBe(true);
    expect(m[3]!.first).toBe(true);
  });
  it('hides system kinds, adds the unread divider and keeps the own-message key stable', () => {
    const own = msg(5, d1, { outgoing: true, key: 'pending:x', seq: null, clientMsgId: 'x' });
    const items = buildItems([msg(1, d1, { kind: 'profile' }), msg(2, d1), own], { unreadFromKey: 'c:2' });
    expect(items.map((i) => i.t)).toEqual(['date', 'unread', 'msg', 'msg']);
    expect(items[3]!.key).toBe('o:x');
    const sequenced = buildItems([msg(2, d1), { ...own, key: 'c:5', seq: 5 }]);
    expect(sequenced[sequenced.length - 1]!.key).toBe('o:x');
  });
});

describe('list refresh merge', () => {
  it('keeps older pages, reuses unchanged objects, reports added messages', () => {
    const old = [msg(1, 1), msg(2, 2), msg(3, 3)];
    const page = [msg(3, 3), msg(4, 4)];
    const { list, added } = mergeLatest(old, page);
    expect(list.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(list[2]).toBe(old[2]);
    expect(added.map((m) => m.seq)).toEqual([4]);
  });
  it('an outbox message that gets a seq is not "added" again', () => {
    const pend = msg(0, 5, { key: 'pending:a', seq: null, clientMsgId: 'a', outgoing: true });
    const { added, list } = mergeLatest([pend], [msg(7, 5, { clientMsgId: 'a', outgoing: true })]);
    expect(added).toEqual([]);
    expect(list.length).toBe(1);
  });
});

describe('linkify', () => {
  it('finds http(s) and www links, trims punctuation, ignores other schemes', () => {
    expect(linkify('see https://a.example/x?y=1, ok')).toEqual(['see ', { href: 'https://a.example/x?y=1', text: 'https://a.example/x?y=1' }, ', ok']);
    expect(linkify('www.example.com.')).toEqual([{ href: 'https://www.example.com', text: 'www.example.com' }, '.']);
    expect(linkify('javascript:alert(1) and ftp://x.y')).toEqual(['javascript:alert(1) and ftp://x.y']);
  });
});
