import { describe, expect, it } from 'vitest';
import { EMPTY, MAX_ENTRIES, byPinRecency, effectiveOn, effectivePins, fold, foldAll, parse, serialize, toBody, type PinRow, type State } from './model';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (seq: number, sender: string, target: number, on: boolean, at: number, tseq = target): PinRow => ({ seq, sender, body: { v: 1, t: 'pin', id: id(target), from: 'bob', seq: tseq, on, at } });
const on = (s: State, t: number): boolean => s.entries.get(id(t))?.on ?? false;

describe('fold', () => {
  it('pin then unpin (tombstone stays), a stale seq never regresses', () => {
    let s = fold(EMPTY, row(10, 'amy', 1, true, 100)).state;
    expect(on(s, 1)).toBe(true);
    s = fold(s, row(12, 'amy', 1, false, 200)).state;
    expect(on(s, 1)).toBe(false);
    expect(s.entries.has(id(1))).toBe(true);
    const r = fold(s, row(11, 'amy', 1, true, 300)); // older row seq arrives late
    expect(r.applied).toBe(false);
    expect(r.state).toBe(s);
  });
  it('a stale retry (lower at) of the same sender and target is dropped', () => {
    let s = fold(EMPTY, row(10, 'amy', 1, true, 100)).state;
    expect(fold(s, row(11, 'amy', 1, false, 100)).applied).toBe(false);
    s = fold(s, row(11, 'amy', 1, false, 101)).state;
    expect(on(s, 1)).toBe(false);
  });
  it('guard is per target: a late retry for pin A still applies after a pin of B', () => {
    let s = fold(EMPTY, row(10, 'amy', 2, true, 500)).state; // B
    const r = fold(s, row(11, 'amy', 1, true, 400)); // A, lower at than B
    expect(r.applied).toBe(true);
    s = r.state;
    expect(on(s, 1) && on(s, 2)).toBe(true);
  });
  it('guard is per sender: two people pinning the same target', () => {
    let s = fold(EMPTY, row(10, 'amy', 1, true, 500)).state;
    s = fold(s, row(11, 'cat', 1, false, 10)).state; // other sender, smaller at: fine
    expect(on(s, 1)).toBe(false);
    expect(s.entries.get(id(1))!.by).toBe('cat');
  });
  it('is idempotent and ignores malformed rows', () => {
    const rows = [row(10, 'amy', 1, true, 1), row(11, 'amy', 2, true, 2)];
    const a = foldAll(EMPTY, rows).state;
    const b = foldAll(a, rows);
    expect(b.applied).toBe(false);
    expect(b.state).toBe(a);
    const bad = [{ seq: 1, sender: 'a', body: { t: 'pin', id: 'x', from: 'b', seq: 1, on: true, at: 1 } }, { seq: 1, sender: 'a', body: null }, { seq: 1, sender: '', body: rows[0]!.body }, { seq: 1, sender: 'a', body: { ...(rows[0]!.body as object), seq: 0 } }];
    for (const r of bad) expect(fold(EMPTY, r as PinRow).applied).toBe(false);
  });
  it('the result does not depend on arrival order of rows of different targets', () => {
    const rows = [row(10, 'amy', 1, true, 5), row(11, 'amy', 2, true, 4), row(12, 'cat', 1, false, 9), row(13, 'amy', 3, true, 6)];
    const fwd = foldAll(EMPTY, rows).state;
    const rev = foldAll(EMPTY, [...rows].reverse()).state;
    for (const t of [1, 2, 3]) expect(on(rev, t)).toBe(on(fwd, t));
  });
  it('caps entries at 200: tombstones go first, then the lowest target seq', () => {
    let s = EMPTY;
    for (let i = 1; i <= MAX_ENTRIES; i++) s = fold(s, row(i, 'amy', i, i !== 5 && i !== 150, i)).state; // 5 and 150 are tombstones
    expect(s.entries.size).toBe(MAX_ENTRIES);
    s = fold(s, row(300, 'amy', 300, true, 300)).state;
    expect(s.entries.size).toBe(MAX_ENTRIES);
    expect(s.entries.has(id(5))).toBe(false); // lowest tombstone
    expect(s.entries.has(id(150))).toBe(true);
    s = fold(s, row(301, 'amy', 301, true, 301)).state;
    expect(s.entries.has(id(150))).toBe(false); // next tombstone
    s = fold(s, row(302, 'amy', 302, true, 302)).state;
    expect(s.entries.has(id(1))).toBe(false); // no tombstone left: lowest tseq
    expect(s.entries.has(id(2))).toBe(true);
  });
});

describe('pending and effective state', () => {
  it('my queued pin counts until the row arrives; the newest queued request wins', () => {
    let s: State = { ...EMPTY, pending: [{ cmid: 'c1', id: id(1), from: 'bob', seq: 3, on: true, at: 5 }] };
    expect(effectiveOn(s, id(1))).toBe(true);
    expect(effectivePins(s)).toMatchObject([{ id: id(1), tseq: 3, pending: true }]);
    s = { ...s, pending: [...s.pending, { cmid: 'c2', id: id(1), from: 'bob', seq: 3, on: false, at: 6 }] };
    expect(effectiveOn(s, id(1))).toBe(false);
    expect(effectivePins(s)).toEqual([]);
  });
});

describe('toBody / storage form', () => {
  it('at rises strictly', () => {
    expect(toBody({ id: id(1), from: 'bob', seq: 2 }, true, 1000, 500).at).toBe(1001);
    expect(toBody({ id: id(1), from: 'bob', seq: 2 }, false, 10, 500).at).toBe(500);
  });
  it('round-trips and re-validates every field', () => {
    const s = foldAll({ ...EMPTY, upTo: 9, sentAt: 7, pending: [{ cmid: 'c', id: id(2), from: 'bob', seq: 1, on: true, at: 3 }] }, [row(10, 'amy', 1, true, 1)]).state;
    const p = parse(serialize(s));
    expect(p.entries.get(id(1))).toMatchObject({ on: true, by: 'amy', rowSeq: 10, tseq: 1 });
    expect(p.entries.get(id(1))!.lastAt.get('amy')).toBe(1);
    expect(p).toMatchObject({ upTo: 9, sentAt: 7, pending: [{ cmid: 'c' }] });
    expect(parse('nope')).toBe(EMPTY);
    const hostile = JSON.stringify({ entries: [['__proto__', true, 'a', 1, 'a', 1, []], [id(1), 'x', 'a', 1, 'a', 1, []]], pending: [{ cmid: 1 }], upTo: -4 });
    expect(parse(hostile)).toMatchObject({ upTo: 0, pending: [] });
    expect(parse(hostile).entries.size).toBe(0);
  });
});

describe('byPinRecency (the bar shows the last pinned first)', () => {
  const e = (n: number, rowSeq: number, at: number, tseq = n, pending = false) => ({ id: id(n), from: 'bob', tseq, by: 'bob', pending, rowSeq: pending ? Number.MAX_SAFE_INTEGER : rowSeq, at });
  it('orders by the seq of the pin row, not by the message seq; ties by `at`, then message seq', () => {
    const list = [e(1, 10, 100, 50), e(2, 12, 90, 3), e(3, 11, 300, 99)];
    expect(list.sort(byPinRecency).map((x) => x.id)).toEqual([id(2), id(3), id(1)]);
    expect([e(4, 5, 10), e(5, 5, 20)].sort(byPinRecency).map((x) => x.id)).toEqual([id(5), id(4)]);
    expect([e(6, 5, 10, 1), e(7, 5, 10, 9)].sort(byPinRecency).map((x) => x.id)).toEqual([id(7), id(6)]);
  });
  it('my own queued pin is the newest; two queued ones by `at`', () => {
    const list = [e(1, 99, 1), e(2, 0, 5, 2, true), e(3, 0, 9, 3, true)];
    expect(list.sort(byPinRecency).map((x) => x.id)).toEqual([id(3), id(2), id(1)]);
  });
  it('effectivePins carries the applied row seq and `at` of the pinner', () => {
    const s = foldAll(EMPTY, [row(7, 'amy', 2, true, 40), row(9, 'bob', 1, true, 30)]).state;
    const got = effectivePins(s).sort(byPinRecency);
    expect(got.map((x) => [x.id, x.rowSeq, x.at])).toEqual([[id(1), 9, 30], [id(2), 7, 40]]);
  });
});
