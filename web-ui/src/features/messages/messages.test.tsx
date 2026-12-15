import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import type { MessageView } from '../../engine';
import { mergeLatest, trimOld } from './MessageList';
import { Bubble, isLongText } from './Bubble';
import { fireEvent } from '@testing-library/preact';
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

describe('merge is bounded by the window and the list by a row cap', () => {
  it('leaves rows older than the page untouched (same objects) and handles a page of only unsequenced rows', () => {
    const old = Array.from({ length: 700 }, (_, i) => msg(i + 1, i + 1));
    const page = [msg(699, 699), msg(700, 700), msg(701, 701)];
    const { list, added } = mergeLatest(old, page);
    expect(list.length).toBe(701);
    expect(list[10]).toBe(old[10]);
    expect(list[698]).toBe(old[698]);
    expect(added.map((m) => m.seq)).toEqual([701]);
    const pend = msg(0, 9, { key: 'pending:z', seq: null, clientMsgId: 'z', outgoing: true });
    const r = mergeLatest([...old.slice(0, 3), pend], [pend]);
    expect(r.list.map((m) => m.key)).toEqual(['c:1', 'c:2', 'c:3', 'pending:z']);
    expect(r.added).toEqual([]);
  });
  it('trimOld keeps the newest rows and the unsequenced tail, and is a no-op under the cap', () => {
    const rows = Array.from({ length: 650 }, (_, i) => msg(i + 1, i + 1));
    const short = rows.slice(0, 600);
    expect(trimOld(short)).toBe(short);
    const pend = msg(0, 9, { key: 'pending:z', seq: null, clientMsgId: 'z', outgoing: true });
    const kept = trimOld([...rows, pend]);
    expect(kept.length).toBe(400);
    expect(kept[0]!.seq).toBe(252);
    expect(kept[kept.length - 1]).toBe(pend);
  });
});

describe('long text bubbles', () => {
  const mount = (text: string) => render(<Bubble msg={msg(1, 1, { body: { v: 1, t: 'text', text } as never })} first last fresh={false} sender={null} locale="en" />);
  it('classifies by characters and lines', () => {
    expect(isLongText('a'.repeat(1500))).toBe(false);
    expect(isLongText('a'.repeat(1501))).toBe(true);
    expect(isLongText('x\n'.repeat(24) + 'x')).toBe(false);
    expect(isLongText('x\n'.repeat(25) + 'x')).toBe(true);
  });
  it('short text has no toggle', () => {
    expect(mount('hello').container.querySelector('.more-toggle')).toBeNull();
  });
  it('clamps long text, keeps the full text in the DOM and toggles', () => {
    const text = 'word '.repeat(400);
    const { container } = mount(text);
    const box = container.querySelector('.clampable')!;
    expect(box.classList.contains('clamped')).toBe(true);
    expect(box.textContent).toBe(text);
    const btn = container.querySelector('.more-toggle') as HTMLButtonElement;
    expect(btn.textContent).toBe('Show more');
    fireEvent.click(btn);
    expect(container.querySelector('.clampable')!.classList.contains('clamped')).toBe(false);
    expect(container.querySelector('.more-toggle')!.textContent).toBe('Show less');
  });
});

describe('linkify', () => {
  it('finds http(s) and www links, trims punctuation, ignores other schemes', () => {
    expect(linkify('see https://a.example/x?y=1, ok')).toEqual(['see ', { href: 'https://a.example/x?y=1', text: 'https://a.example/x?y=1' }, ', ok']);
    expect(linkify('www.example.com.')).toEqual([{ href: 'https://www.example.com', text: 'www.example.com' }, '.']);
    expect(linkify('javascript:alert(1) and ftp://x.y')).toEqual(['javascript:alert(1) and ftp://x.y']);
  });
});
