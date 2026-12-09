import { describe, expect, it } from 'vitest';
import type { MessageView } from '../../engine';
import { buildItems } from './grouping';

const msg = (seq: number, ts: number, over: Partial<MessageView> = {}): MessageView =>
  ({ key: `c:${seq}`, chatId: 'c', seq, clientMsgId: `id${seq}`, senderUserId: 'u1', outgoing: false, ts, kind: 'text', body: { v: 1, t: 'text', text: `m${seq}` }, state: 'ok', ...over }) as MessageView;
const wp = (seq: number, ts: number, over: Partial<MessageView> = {}) => msg(seq, ts, { kind: 'wallpaper', body: { v: 1, t: 'wallpaper', kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true, at: ts } as never, ...over });
const d1 = new Date(2026, 2, 1, 10, 0).getTime();
const d2 = new Date(2026, 2, 2, 9, 0).getTime();
type M = Extract<ReturnType<typeof buildItems>[number], { t: 'msg' }>;
const msgs = (items: ReturnType<typeof buildItems>) => items.filter((i): i is M => i.t === 'msg');

describe('grouping with a wallpaper service line', () => {
  it('breaks bubble grouping on both sides: the bubble before keeps its tail, the one after starts a new group', () => {
    const [a, line, b] = msgs(buildItems([msg(1, d1), wp(2, d1 + 1000, { senderUserId: 'u1' }), msg(3, d1 + 2000)]));
    expect([a!.first, a!.last]).toEqual([true, true]);
    expect([line!.first, line!.last]).toEqual([true, true]);
    expect([b!.first, b!.last]).toEqual([true, true]);
  });
  it('ordinary grouping is unchanged around it', () => {
    const items = msgs(buildItems([msg(1, d1), msg(2, d1 + 1000), wp(3, d1 + 2000), msg(4, d1 + 3000), msg(5, d1 + 4000)]));
    expect(items.map((i) => [i.first, i.last])).toEqual([
      [true, false],
      [false, true],
      [true, true],
      [true, false],
      [false, true],
    ]);
  });
  it('a wallpaper row on a new day gets the date separator before it; its key stays stable for an own pending row', () => {
    const items = buildItems([msg(1, d1), wp(2, d2, { outgoing: true, seq: null, key: 'pending:x', clientMsgId: 'x' }), msg(3, d2 + 1000)]);
    expect(items.map((i) => i.t)).toEqual(['date', 'msg', 'date', 'msg', 'msg']);
    expect(items[3]!.key).toBe('o:x');
  });
  it('the unread divider still lands before the first unread message', () => {
    const items = buildItems([msg(1, d1), wp(2, d1 + 1000), msg(3, d1 + 2000)], { unreadFromKey: 'c:3' });
    expect(items.map((i) => i.t)).toEqual(['date', 'msg', 'msg', 'unread', 'msg']);
  });
  it('in a group chat the row is skipped entirely (no row, no day separator of its own)', () => {
    const items = buildItems([msg(1, d1), wp(2, d2), msg(3, d2 + 1000)], { direct: false });
    expect(items.map((i) => i.t)).toEqual(['date', 'msg', 'date', 'msg']);
    expect(msgs(items).map((i) => i.msg.kind)).toEqual(['text', 'text']);
    expect(buildItems([wp(1, d1)], { direct: false })).toEqual([]);
    expect(msgs(buildItems([wp(1, d1)], { direct: true }))).toHaveLength(1);
  });
});
