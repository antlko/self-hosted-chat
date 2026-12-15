import { describe, expect, it } from 'vitest';
import type { TodoBody, TodoItem, TodoOpBody, VoteBody } from '../../engine/body';
import { EMPTY, MAX_OWN, MAX_PENDING_BYTES_PER_DEVICE, MAX_PENDING_AGE_MS, MAX_PENDING_BYTES, MAX_PENDING_PER_DEVICE, MAX_PENDING_ROWS, OWN_SEQ_BASE, applyRow, boundPending, highestOwnAt, parse, purge, serialize, settle, withOwn, type EventBody, type EventRow, type Resolved, type State, type Target } from './model';
import { ballotOf, derivePoll, validChoice } from './model-poll';
import { acceptTodoOp, deriveTodo } from './model-todo';
import { MAX_CARD_OPS, MAX_CARDS, MAX_OPS_PER_SENDER_SLOT, MAX_SLOTS, MAX_STRUCT_OPS_PER_SENDER } from './slots';
import { MAX_UNKNOWN_ITEM_SLOTS } from './model-todo';
import { checkBody } from './store';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const ID2 = '123e4567-e89b-42d3-a456-426614174001';
const NOW = 1_800_000_000_000;
const A = 'alice'; // author
const B = 'bob';
const C = 'carol';

const items = (...ids: string[]): TodoItem[] => ids.map((id) => ({ id, text: `t-${id}` }));
const todoBody = (shared: boolean, ...ids: string[]): Pick<TodoBody, 'title' | 'items' | 'shared'> => ({ title: 'T', items: items(...(ids.length ? ids : ['a', 'b', 'c'])), shared });
const todo = (shared = true, ...ids: string[]): Target => ({ id: ID, kind: 'todo', author: A, body: todoBody(shared, ...ids) });
const poll = (multi = false, n = 3): Target => ({ id: ID, kind: 'poll', author: A, body: { q: 'Q', opts: Array.from({ length: n }, (_, i) => `o${i}`), multi } });

const tb = { v: 1, t: 'todo_op', id: ID, from: A, h: 1 } as const;
const check = (at: number, item: string, on: boolean, o: Partial<{ id: string; from: string }> = {}): TodoOpBody => ({ ...tb, ...o, at, op: 'check', item, on });
const add = (at: number, ...ids: string[]): TodoOpBody => ({ ...tb, at, op: 'add', items: items(...ids) });
const set = (at: number, title: string, ...ids: string[]): TodoOpBody => ({ ...tb, at, op: 'set', title, items: items(...ids) });
const vb = { v: 1, t: 'vote', id: ID, from: A, h: 1 } as const;
const ballot = (at: number, ...ch: number[]): VoteBody => ({ ...vb, at, ch });
const end = (at: number): VoteBody => ({ ...vb, at, end: true });
const row = (seq: number, sender: string, body: EventBody, device = `${sender}-dev`): EventRow => ({ seq, sender, device, ts: NOW, body });

function fold(rows: readonly EventRow[], t: Resolved, s: State = EMPTY): State {
  return rows.reduce((st, r) => applyRow(st, r, t, NOW), s);
}
const todoView = (s: State, t: Extract<Target, { kind: 'todo' }>) => deriveTodo(s.cards.get(t.id), t.body);
const checked = (s: State, t: Extract<Target, { kind: 'todo' }>): string[] => todoView(s, t).items.filter((i) => i.checked).map((i) => i.id);
const pollView = (s: State, t: Extract<Target, { kind: 'poll' }>) => derivePoll(s.cards.get(t.id), t.body);
const counts = (s: State, t: Extract<Target, { kind: 'poll' }>): number[] => pollView(s, t).opts.map((o) => o.count);

// small seeded PRNG so shuffles are reproducible
function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 2 ** 32;
  };
}
function shuffled<T>(a: readonly T[], r: () => number): T[] {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [x[i], x[j]] = [x[j]!, x[i]!];
  }
  return x;
}

describe('checklist rights', () => {
  const t = todo(false) as Extract<Target, { kind: 'todo' }>;
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('the author ticks and unticks; the last writer by seq wins', () => {
    let s = fold([row(1, A, check(1, 'a', true))], t);
    expect(checked(s, t)).toEqual(['a']);
    s = fold([row(2, A, check(2, 'a', false))], t, s);
    expect(checked(s, t)).toEqual([]);
    expect(todoView(fold([row(1, A, check(1, 'a', true)), row(2, A, check(2, 'b', true))], t), t)).toMatchObject({ done: 2, total: 3 });
  });
  it('a non-author check on a list that is not shared is ignored; on a shared list it counts and shows who ticked', () => {
    expect(checked(fold([row(1, B, check(1, 'a', true))], t), t)).toEqual([]);
    const s = fold([row(1, B, check(1, 'a', true))], ts);
    expect(todoView(s, ts).items[0]).toMatchObject({ id: 'a', checked: true, by: B });
  });
  it('across senders the higher seq wins whatever the `at` values (no cross-sender clock ordering)', () => {
    const s = fold([row(1, B, check(9_999_999, 'a', true)), row(2, C, check(1, 'a', false))], ts);
    expect(checked(s, ts)).toEqual([]); // C's later row wins although B's clock is far ahead
    const s2 = fold([row(1, C, check(1, 'a', false)), row(2, B, check(9_999_999, 'a', true))], ts);
    expect(checked(s2, ts)).toEqual(['a']);
  });
  it('a late retry (higher seq, lower `at`) from the same sender is dropped by the at guard', () => {
    const s = fold([row(5, B, check(100, 'a', true)), row(6, B, check(50, 'a', false))], ts);
    expect(checked(s, ts)).toEqual(['a']);
  });
  it('`from` that is not the target author makes the row void', () => {
    expect(checked(fold([row(1, A, check(1, 'a', true, { from: B }))], t), t)).toEqual([]);
  });
  it('a check on an item that does not exist does nothing', () => {
    const s = fold([row(1, A, check(1, 'zz', true))], t);
    expect(todoView(s, t).done).toBe(0);
    expect(todoView(s, t).items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
  it('set: author only; forged `set` (third member, shared or not) is ignored', () => {
    for (const target of [t, ts]) {
      const s = fold([row(1, C, set(1, 'HACKED', 'x'))], target);
      expect(todoView(s, target)).toMatchObject({ title: 'T', total: 3 });
      expect(s.cards.size).toBe(0);
    }
    const s = fold([row(1, A, set(1, 'New', 'a', 'x'))], ts);
    expect(todoView(s, ts)).toMatchObject({ title: 'New', total: 2 });
  });
  it('set keeps ticks of surviving ids, drops removed ones, new ids start unchecked, even when an id comes back later', () => {
    const rows = [row(1, A, check(1, 'a', true)), row(2, A, check(2, 'b', true)), row(3, A, set(3, 'T2', 'a', 'n1')), row(4, A, check(4, 'n1', true))];
    let s = fold(rows, ts);
    expect(checked(s, ts)).toEqual(['a', 'n1']);
    // b is gone; adding b again later gives a fresh unchecked b (its old tick belongs to the old incarnation)
    s = fold([row(5, A, add(5, 'b'))], ts, s);
    expect(todoView(s, ts).items.map((i) => [i.id, i.checked])).toEqual([['a', true], ['n1', true], ['b', false]]);
    // a tick sent while the item did not exist does not stick to the later incarnation
    s = fold([row(6, A, set(6, 'T3', 'a')), row(7, B, check(7, 'q', true)), row(8, A, add(8, 'q'))], ts, s);
    expect(todoView(s, ts).items.map((i) => [i.id, i.checked])).toEqual([['a', true], ['q', false]]);
  });
  it('add: any member of a shared list, author only otherwise; colliding ids ignored; never more than 100 items', () => {
    expect(todoView(fold([row(1, B, add(1, 'n'))], ts), ts).total).toBe(4);
    expect(todoView(fold([row(1, B, add(1, 'n'))], t), t).total).toBe(3);
    expect(todoView(fold([row(1, A, add(1, 'a', 'n'))], t), t).items.map((i) => i.text)).toEqual(['t-a', 't-b', 't-c', 't-n']); // `a` collided: the original text stays
    const big = todo(true, ...Array.from({ length: 98 }, (_, i) => `i${i}`)) as Extract<Target, { kind: 'todo' }>;
    const s = fold([row(1, B, add(1, 'x1', 'x2', 'x3'))], big);
    expect(todoView(s, big).total).toBe(100); // the third item did not fit
  });
  it('a deleted target purges its state and later rows are dropped', () => {
    let s = fold([row(1, A, check(1, 'a', true))], ts);
    expect(s.cards.size).toBe(1);
    s = fold([row(2, A, check(2, 'b', true))], 'deleted', s);
    expect(s.cards.size).toBe(0);
    s = fold([row(3, A, check(3, 'c', true))], 'deleted', s);
    expect(s).toMatchObject({ pending: [] });
    expect(purge(s, ID)).toBe(s);
  });
  it('rows of the wrong kind for the target are ignored (a vote for a checklist)', () => {
    expect(fold([row(1, A, ballot(1, 0))], ts).cards.size).toBe(0);
    expect(fold([row(1, A, check(1, 'a', true))], poll()).cards.size).toBe(0);
  });
});

describe('order independence (the fold depends on the set of rows, not on arrival order)', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('checklist: 200 random shuffles of a mixed stream give the same view', () => {
    const rows = [
      row(1, A, check(1, 'a', true)),
      row(2, B, check(5, 'a', false)),
      row(3, C, check(3, 'b', true)),
      row(4, A, add(4, 'd', 'e')),
      row(5, B, check(7, 'd', true)),
      row(6, A, set(9, 'Renamed', 'a', 'b', 'd', 'f')),
      row(7, C, check(8, 'f', true)),
      row(8, B, check(6, 'b', false)), // at lower than B's 7: dropped by the guard (a late retry)
      row(9, A, add(12, 'g')),
      row(10, A, set(13, 'Final', 'a', 'd', 'g', 'h')),
      row(11, B, check(20, 'g', true)),
      row(12, C, check(21, 'a', true)),
    ];
    const ref = todoView(fold(rows, ts), ts);
    expect(ref.title).toBe('Final');
    expect(ref.items.map((i) => i.id)).toEqual(['a', 'd', 'g', 'h']);
    const r = rng(7);
    for (let i = 0; i < 200; i++) expect(todoView(fold(shuffled(rows, r), ts), ts)).toEqual(ref);
  });
  it('checklist: pending rows settled after the target arrives equal rows folded with the target known', () => {
    const rows = [row(1, A, check(1, 'a', true)), row(2, B, check(2, 'b', true)), row(3, A, add(3, 'z')), row(4, C, check(4, 'z', true))];
    const direct = fold(rows, ts);
    const r = rng(3);
    for (let i = 0; i < 50; i++) {
      const waiting = fold(shuffled(rows, r), null);
      expect(waiting.cards.size).toBe(0);
      expect(waiting.pending).toHaveLength(4);
      const settled = settle(waiting, ts, ID);
      expect(settled.pending).toHaveLength(0);
      expect(todoView(settled, ts)).toEqual(todoView(direct, ts));
    }
  });
  it('poll: shuffles of ballots, retries, a close and a late vote give the same tally', () => {
    const t = poll(true, 4) as Extract<Target, { kind: 'poll' }>;
    const rows = [
      row(1, A, ballot(1, 0)),
      row(2, B, ballot(2, 1, 2)),
      row(3, C, ballot(3, 3)),
      row(4, B, ballot(4, 2)),
      row(5, C, ballot(2, 0)), // a retry that carries an older `at`: dropped
      row(6, A, end(9)),
      row(7, B, ballot(10, 0, 1)), // after the close: ignored
      row(8, C, ballot(11)), // a take-back after the close: ignored
      row(9, B, end(12)), // a forged close: ignored
    ];
    const ref = pollView(fold(rows, t), t);
    expect(ref.closed).toBe(true);
    expect(ref.opts.map((o) => o.count)).toEqual([1, 0, 1, 1]);
    const r = rng(11);
    for (let i = 0; i < 200; i++) expect(pollView(fold(shuffled(rows, r), t), t)).toEqual(ref);
  });
});

describe('poll rules', () => {
  const t = poll(false, 3) as Extract<Target, { kind: 'poll' }>;
  const tm = poll(true, 3) as Extract<Target, { kind: 'poll' }>;
  it('validChoice: range, duplicates, single-choice length', () => {
    expect(validChoice([], { opts: ['a', 'b'], multi: false })).toBe(true);
    expect(validChoice([1], { opts: ['a', 'b'], multi: false })).toBe(true);
    expect(validChoice([0, 1], { opts: ['a', 'b'], multi: false })).toBe(false);
    expect(validChoice([0, 1], { opts: ['a', 'b'], multi: true })).toBe(true);
    expect(validChoice([2], { opts: ['a', 'b'], multi: true })).toBe(false);
    expect(validChoice([-1], { opts: ['a', 'b'], multi: true })).toBe(false);
    expect(validChoice([0, 0], { opts: ['a', 'b'], multi: true })).toBe(false);
    expect(validChoice([0.5], { opts: ['a', 'b'], multi: true })).toBe(false);
  });
  it('one slot per voter: the latest ballot replaces the earlier, [] takes it back, everybody (also the author) votes', () => {
    let s = fold([row(1, B, ballot(1, 0)), row(2, C, ballot(2, 0)), row(3, A, ballot(3, 2))], t);
    expect(counts(s, t)).toEqual([2, 0, 1]);
    expect(pollView(s, t).voters).toBe(3);
    expect(pollView(s, t).opts[0]!.voters).toEqual([B, C]); // voters are always visible
    s = fold([row(4, B, ballot(4, 1))], t, s);
    expect(counts(s, t)).toEqual([1, 1, 1]);
    s = fold([row(5, B, ballot(5))], t, s);
    expect(counts(s, t)).toEqual([1, 0, 1]);
    expect(pollView(s, t).voters).toBe(2);
    expect(ballotOf(s.cards.get(ID), B)).toEqual([]);
    expect(ballotOf(s.cards.get(ID), C)).toEqual([0]);
  });
  it('an out-of-range index, a single-choice poll with two choices and a wrong target author are ignored', () => {
    expect(fold([row(1, B, ballot(1, 3))], t).cards.size).toBe(0);
    expect(fold([row(1, B, ballot(1, 0, 1))], t).cards.size).toBe(0);
    expect(counts(fold([row(1, B, ballot(1, 0, 1))], tm), tm)).toEqual([1, 1, 0]);
    expect(fold([row(1, B, { ...ballot(1, 0), from: C })], t).cards.size).toBe(0);
  });
  it('only the author closes; a vote with a higher seq than the close is ignored; votes before it count even when they arrive later', () => {
    let s = fold([row(2, B, end(2))], t);
    expect(pollView(s, t).closed).toBe(false); // forged close by a member
    s = fold([row(3, A, end(3)), row(4, C, ballot(4, 1))], t, s);
    expect(pollView(s, t)).toMatchObject({ closed: true, voters: 0 });
    s = fold([row(1, B, ballot(1, 2))], t, s); // sequenced before the close, delivered after it
    expect(counts(s, t)).toEqual([0, 0, 1]);
    expect(ballotOf(s.cards.get(ID), C)).toEqual([]);
  });
});

describe('pending rows', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('rows for an unknown target wait, are not duplicated, and fold when the target shows up', () => {
    let s = fold([row(1, B, check(1, 'a', true)), row(1, B, check(1, 'a', true))], null);
    expect(s.pending).toHaveLength(1);
    expect(s.cards.size).toBe(0);
    s = settle(s, ts, ID);
    expect(s.pending).toHaveLength(0);
    expect(checked(s, ts)).toEqual(['a']);
    expect(settle(s, ts, ID)).toBe(s);
  });
  it('rows of other targets stay waiting; a deleted target drops its waiting rows', () => {
    let s = fold([row(1, B, check(1, 'a', true)), row(2, B, { ...check(2, 'a', true), id: ID2 })], null);
    s = settle(s, ts, ID);
    expect(s.pending.map((r) => r.body.id)).toEqual([ID2]);
    s = settle(s, 'deleted', ID2);
    expect(s.pending).toHaveLength(0);
  });
  it('120 days: old rows are dropped when the queue is bounded', () => {
    const old: EventRow = { ...row(1, B, check(1, 'a', true)), ts: NOW - MAX_PENDING_AGE_MS - 1 };
    const fresh: EventRow = { ...row(2, B, check(2, 'a', true)), ts: NOW - MAX_PENDING_AGE_MS + 1000 };
    expect(boundPending([old, fresh], NOW)).toEqual([fresh]);
  });
  it(`${MAX_PENDING_PER_DEVICE} per sender device (newest kept), ${MAX_PENDING_ROWS} per chat (oldest dropped)`, () => {
    const rows = Array.from({ length: MAX_PENDING_PER_DEVICE + 20 }, (_, i) => row(i + 1, B, check(i + 1, 'a', i % 2 === 0), 'b-dev'));
    const b = boundPending(rows, NOW);
    expect(b).toHaveLength(MAX_PENDING_PER_DEVICE);
    expect(b[0]!.seq).toBe(21);
    const many = Array.from({ length: MAX_PENDING_ROWS + 50 }, (_, i) => row(i + 1, B, check(i + 1, 'a', true), `dev${i}`));
    const m = boundPending(many, NOW);
    expect(m.length).toBeLessThanOrEqual(MAX_PENDING_ROWS);
    expect(m[m.length - 1]!.seq).toBe(MAX_PENDING_ROWS + 50);
  });
  it('a byte budget keeps hostile large rows from filling the device', () => {
    const big = (i: number): EventRow => row(i, B, { ...set(i, 'T'), items: Array.from({ length: 100 }, (_, k) => ({ id: `i${k}`, text: 'x'.repeat(200) })) } as TodoOpBody, `d${i}`);
    const b = boundPending(Array.from({ length: 200 }, (_, i) => big(i + 1)), NOW);
    expect(JSON.stringify(b).length).toBeLessThan(MAX_PENDING_BYTES * 2);
    expect(b.length).toBeLessThan(200);
    expect(b[b.length - 1]!.seq).toBe(200);
  });
});

describe('caps', () => {
  it('ops per (slot, sender) are limited and the newest decide', () => {
    const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
    const rows = Array.from({ length: MAX_OPS_PER_SENDER_SLOT + 10 }, (_, i) => row(i + 1, B, check(i + 1, 'a', i % 2 === 0)));
    const s = fold(rows, ts);
    expect(s.cards.get(ID)!.slots.get('c:a')!.get(B)!).toHaveLength(MAX_OPS_PER_SENDER_SLOT);
    expect(checked(s, ts)).toEqual([]); // last op (i = 15, odd) is an untick
  });
  it('slots, ops per card and cards per chat are bounded', () => {
    const ids = Array.from({ length: 320 }, (_, i) => `i${i}`);
    const ts: Extract<Target, { kind: 'todo' }> = { id: ID, kind: 'todo', author: A, body: { title: 'T', items: items(...ids), shared: true } };
    const s = fold(ids.map((id, i) => row(i + 1, B, check(i + 1, id, true))), ts);
    const c = s.cards.get(ID)!;
    expect(c.slots.size).toBeLessThanOrEqual(MAX_SLOTS);
    let total = 0;
    for (const m of c.slots.values()) for (const l of m.values()) total += l.length;
    expect(total).toBeLessThanOrEqual(MAX_CARD_OPS);
    let st: State = EMPTY;
    for (let i = 0; i < MAX_CARDS + 25; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      st = applyRow(st, row(i + 1, A, { ...check(i + 1, 'a', true), id }), { id, kind: 'todo', author: A, body: todoBody(true) }, NOW);
    }
    expect(st.cards.size).toBe(MAX_CARDS);
    expect(st.cards.has('00000000-0000-4000-8000-000000000000')).toBe(false); // least recently touched goes first
  });
});

describe('my queued events (optimistic view) and the clock', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('own events fold on top of the stored state without being persisted; they beat stored rows', () => {
    const s: State = { ...fold([row(1, B, check(1, 'a', true))], ts), own: [{ cmid: 'c1', id: ID, body: check(5, 'a', false) }, { cmid: 'c2', id: ID, body: check(6, 'b', true) }] };
    expect(checked(s, ts)).toEqual(['a']);
    const v = withOwn(s, ts, C);
    expect(checked(v, ts)).toEqual(['b']);
    expect(v.cards.get(ID)!.slots.get('c:b')!.get(C)![0]!.seq).toBe(OWN_SEQ_BASE + 1);
    expect(withOwn(s, { ...ts, id: ID2 }, C)).toBe(s);
  });
  it('highestOwnAt covers sent, queued and stored events of this user', () => {
    const s: State = { ...fold([row(1, C, check(40, 'a', true))], ts), sentAt: 30, own: [{ cmid: 'c1', id: ID, body: check(50, 'b', true) }] };
    expect(highestOwnAt(s, C)).toBe(50);
    expect(highestOwnAt({ ...s, own: [] }, C)).toBe(40);
    expect(highestOwnAt({ ...s, own: [] }, B)).toBe(30);
  });
  it('MAX_OWN is exported for the sender', () => {
    expect(MAX_OWN).toBe(40);
  });
});

describe('storage form', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('round trips cards, pending, own and counters', () => {
    let s = fold([row(1, B, check(1, 'a', true)), row(2, A, set(2, 'X', 'a', 'z')), row(3, C, check(3, 'z', true))], ts);
    s = fold([row(4, C, { ...check(4, 'a', true), id: ID2 })], null, s);
    s = { ...s, upTo: 9, sentAt: 77, own: [{ cmid: 'cm1', id: ID, body: check(80, 'a', false) }] };
    const back = parse(serialize(s), checkBody);
    expect(back.upTo).toBe(9);
    expect(back.sentAt).toBe(77);
    expect(back.pending).toEqual(s.pending);
    expect(back.own).toEqual(s.own);
    expect(todoView(back, ts)).toEqual(todoView(s, ts));
    const p = fold([row(1, B, ballot(1, 2)), row(2, A, end(2))], poll(true) as Extract<Target, { kind: 'poll' }>);
    expect(pollView(parse(serialize(p), checkBody), poll(true) as Extract<Target, { kind: 'poll' }>)).toEqual(pollView(p, poll(true) as Extract<Target, { kind: 'poll' }>));
  });
  it('garbage never throws and invalid parts are dropped', () => {
    expect(parse('not json', checkBody)).toBe(EMPTY);
    expect(parse('{}', checkBody)).toMatchObject({ upTo: 0, sentAt: 0, pending: [], own: [] });
    const evil = JSON.stringify({
      v: 1,
      cards: [
        ['not-a-uuid', 'todo', 1, []],
        [ID, 'todo', 1, [['c:a', [['bob', [[1, 1, 'not-boolean'], [2, 2, true]]]]], ['zz', [['bob', [[3, 3, true]]]]], ['s', [['bob', [[4, 4, { k: 'set', title: 1, items: [] }]]]]]]],
        [ID2, 'poll', 1, [['v', [['bob', [[1, 1, [0, 0]], [2, 2, [1, 99]], [3, 3, [1]]]]]]]],
      ],
      pending: [[1, 'bob', 'd', 1, { v: 1, t: 'text', text: 'x' }], [2, 'bad user!', 'd', 1, {}], [3, 'bob', 'd', NOW, { ...check(1, 'a', true) }]],
      own: [{ cmid: '', id: ID, body: check(1, 'a', true) }, { cmid: 'x', id: ID2, body: check(1, 'a', true) }, { cmid: 'ok', id: ID, body: check(1, 'a', true) }],
      upTo: -3,
      sentAt: 'x',
    });
    const s = parse(evil, checkBody);
    expect([...s.cards.keys()]).toEqual([ID, ID2]);
    expect(s.cards.get(ID)!.slots.get('c:a')!.get('bob')).toEqual([{ seq: 2, at: 2, d: true }]);
    expect(s.cards.get(ID)!.slots.has('zz')).toBe(false);
    expect(s.cards.get(ID)!.slots.has('s')).toBe(false);
    expect(s.cards.get(ID2)!.slots.get('v')!.get('bob')).toEqual([{ seq: 3, at: 3, d: [1] }]);
    expect(s.pending).toHaveLength(1);
    expect(s.own.map((o) => o.cmid)).toEqual(['ok']);
    expect(s.upTo).toBe(0);
    expect(s.sentAt).toBe(0);
  });
});

describe('regressions from review: structure log and cap-fill', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  const view = (s: State) => todoView(s, ts).items.map((i) => i.id);
  it('more than 6 separate adds all survive (the structure log is never trimmed)', () => {
    const rows = Array.from({ length: 9 }, (_, i) => row(i + 1, A, add(i + 1, `n${i + 1}`)));
    expect(view(fold(rows, ts))).toEqual(['a', 'b', 'c', ...Array.from({ length: 9 }, (_, i) => `n${i + 1}`)]);
  });
  it('a set followed by more than 6 adds keeps the set; any arrival order gives the same list', () => {
    const rows = [row(1, A, set(1, 'Fresh', 'x', 'y')), ...Array.from({ length: 8 }, (_, i) => row(i + 2, i % 2 ? A : B, add(i + 2, `m${i}`)))];
    const ref = todoView(fold(rows, ts), ts);
    expect(ref.title).toBe('Fresh');
    expect(ref.items.map((i) => i.id)).toEqual(['x', 'y', ...Array.from({ length: 8 }, (_, i) => `m${i}`)]);
    const r = rng(5);
    for (let i = 0; i < 100; i++) expect(todoView(fold(shuffled(rows, r), ts), ts)).toEqual(ref);
  });
  it('a sender holds at most MAX_STRUCT_OPS_PER_SENDER structure ops; the earlier ones stay', () => {
    const rows = Array.from({ length: MAX_STRUCT_OPS_PER_SENDER + 5 }, (_, i) => row(i + 1, B, add(i + 1, `z${i}`)));
    const s = fold(rows, ts);
    expect(s.cards.get(ID)!.slots.get('s')!.get(B)).toHaveLength(MAX_STRUCT_OPS_PER_SENDER);
    expect(view(s)).toContain('z0');
  });
  it('a member flooding junk item ids cannot lock others out: Bob\'s tick still counts', () => {
    const junk = Array.from({ length: 150 }, (_, i) => row(i + 1, 'mallory', check(i + 1, `j${i}`, true)));
    const s = fold([...junk, row(200, B, check(1, 'a', true)), row(201, C, check(1, 'b', true))], ts);
    expect(checked(s, ts)).toEqual(['a', 'b']);
    const mal = [...s.cards.get(ID)!.slots].filter(([slot, m]) => slot.startsWith('c:') && m.has('mallory')).length;
    expect(mal).toBe(MAX_UNKNOWN_ITEM_SLOTS);
    expect(s.cards.get(ID)!.slots.size).toBeLessThan(MAX_SLOTS);
  });
  it('a tick that overtook its add still counts once the add arrives (within the unknown-id budget)', () => {
    const s = fold([row(2, B, check(2, 'late', true)), row(1, A, add(1, 'late'))], ts);
    expect(todoView(s, ts).items.find((i) => i.id === 'late')).toMatchObject({ checked: true });
  });
  it('a flood of cards beyond the cap evicts the oldest but resets upTo so the next catch-up rebuilds it', () => {
    let st: State = { ...EMPTY, upTo: 77 };
    for (let i = 0; i < MAX_CARDS + 3; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      st = applyRow(st, row(i + 1, B, { ...check(i + 1, 'a', true), id }), { id, kind: 'todo', author: A, body: todoBody(true) }, NOW);
    }
    expect(st.cards.size).toBe(MAX_CARDS);
    expect(st.upTo).toBe(0);
  });
  it('one device cannot crowd the pending queue: per-device byte quota, others keep theirs', () => {
    const big = (i: number, dev: string): EventRow => row(i, B, { ...set(i, 'T'), items: Array.from({ length: 100 }, (_, k) => ({ id: `i${k}`, text: 'é'.repeat(100) })) } as TodoOpBody, dev);
    const mine = row(1, C, check(1, 'a', true), 'carol-dev');
    const b = boundPending([mine, ...Array.from({ length: 100 }, (_, i) => big(i + 2, 'mallory-dev'))], NOW);
    expect(b.some((r) => r.device === 'carol-dev')).toBe(true);
    expect(b.filter((r) => r.device === 'mallory-dev').length * 20_000).toBeLessThanOrEqual(MAX_PENDING_BYTES_PER_DEVICE + 40_000);
  });
});

describe('author structure log compaction', () => {
  const ts = todo(true) as Extract<Target, { kind: 'todo' }>;
  it('the author is never locked out: 230 sequential sets and adds keep working and the last edits win', () => {
    const rows: EventRow[] = [];
    for (let i = 1; i <= 230; i++) rows.push(row(i, A, i % 5 === 0 ? add(i, `n${i}`) : set(i, `v${i}`, 'a', 'b', `k${i}`)));
    // plain replay without any compaction (each op is folded alone, so the cap never triggers)
    const s = fold(rows, ts);
    const v = todoView(s, ts);
    expect(v.title).toBe('v229');
    expect(v.items.map((i) => i.id)).toEqual(['a', 'b', 'k229', 'n230']); // 229 = set, 230 = add
    expect(s.cards.get(ID)!.slots.get('s')!.get(A)!.length).toBeLessThanOrEqual(100);
  });
  it('compaction keeps ticks made before it (incarnations survive) and removed rows stay removed', () => {
    const rows: EventRow[] = [row(1, A, add(1, 'keep')), row(2, B, check(2, 'keep', true)), row(3, B, check(3, 'a', true))];
    for (let i = 4; i <= 120; i++) rows.push(row(i, A, set(i, `v${i}`, 'a', 'keep', ...(i % 2 ? ['odd'] : []))));
    rows.push(row(121, A, set(121, 'last', 'keep')));
    const s = fold(rows, ts);
    expect(s.cards.get(ID)!.slots.get('s')!.get(A)!.length).toBeLessThan(100);
    expect(todoView(s, ts).items.map((i) => [i.id, i.checked])).toEqual([['keep', true]]);
    const small = todoView(fold(rows.filter((r) => r.seq >= 119 || r.seq <= 3), ts), ts);
    expect(small.items.map((i) => i.id)).toEqual(['keep']);
  });
  it('a non-author is still refused at the cap, and the sender-side check says so', () => {
    const rows = Array.from({ length: MAX_STRUCT_OPS_PER_SENDER }, (_, i) => row(i + 1, B, add(i + 1, `z${i}`)));
    const s = fold(rows, ts);
    expect(acceptTodoOp(add(999, 'q') as never, B, 999, ts, s.cards.get(ID))).toBeNull();
    expect(acceptTodoOp(add(999, 'q') as never, B, 999, ts, undefined)).not.toBeNull();
    expect(acceptTodoOp(add(999, 'q') as never, A, 999, ts, s.cards.get(ID))).not.toBeNull();
  });
});
