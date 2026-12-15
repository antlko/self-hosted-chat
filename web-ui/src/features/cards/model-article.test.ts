import { describe, expect, it } from 'vitest';
import { decodeBody, encodeBody, MAX_BODY_BYTES, type ArticleOpBody } from '../../engine/body';
import { EMPTY, applyRow, parse, serialize, type EventRow, type State, type Target } from './model';
import { deriveArticle } from './model-article';
import { checkBody } from './store';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const NOW = 1_800_000_000_000;
const A = 'alice';
const B = 'bob';
const art: Target = { id: ID, kind: 'article', author: A, body: { title: 'T', md: 'orig' } };
const op = (at: number, md: string, o: Partial<ArticleOpBody> = {}): ArticleOpBody => ({ v: 1, t: 'article_op', id: ID, from: A, at, h: 1, op: 'set', title: 'T2', md, ...o });
const row = (seq: number, sender: string, body: ArticleOpBody): EventRow => ({ seq, sender, device: `${sender}-d`, ts: NOW, body });
const fold = (rows: EventRow[], s: State = EMPTY): State => rows.reduce((st, r) => applyRow(st, r, art, NOW), s);
const view = (s: State) => deriveArticle(s.cards.get(ID), art.body, A);

describe('article edit rules', () => {
  it('no edit: the sent text', () => {
    expect(view(EMPTY)).toEqual({ title: 'T', md: 'orig', edited: false });
  });
  it('only the author edits; the highest seq wins; a lower at (late retry) is dropped', () => {
    expect(view(fold([row(5, B, op(10, 'evil'))])).edited).toBe(false);
    expect(view(fold([row(5, A, op(10, 'one')), row(6, A, op(11, 'two'))]))).toEqual({ title: 'T2', md: 'two', edited: true });
    expect(view(fold([row(5, A, op(20, 'one')), row(6, A, op(11, 'stale'))])).md).toBe('one');
  });
  it('the result does not depend on arrival order', () => {
    const rows = [row(5, A, op(10, 'one')), row(6, A, op(11, 'two')), row(7, A, op(12, 'three'))];
    expect(view(fold([...rows].reverse())).md).toBe('three');
    expect(view(fold([rows[1]!, rows[2]!, rows[0]!])).md).toBe('three');
  });
  it('an event whose `from` is not the real author is ignored', () => {
    expect(view(fold([row(5, A, op(10, 'x', { from: B }))])).edited).toBe(false);
  });
  it('survives storage and keeps only the newest few edits', () => {
    const s = fold([1, 2, 3, 4, 5].map((i) => row(i, A, op(10 + i, `v${i}`))));
    expect(s.cards.get(ID)!.slots.get('a')!.get(A)!.length).toBe(3);
    const back = parse(serialize(s), checkBody);
    expect(view(back).md).toBe('v5');
  });
});

describe('article_op wire', () => {
  const enc = (o: unknown) => decodeBody(encodeBody(o as never));
  it('round-trips and validates', () => {
    expect(enc(op(5, 'x'))).toEqual(op(5, 'x'));
    expect(enc({ ...op(5, 'x'), h: undefined })).toEqual({ v: 1, t: 'unknown' });
    expect(enc({ ...op(5, 'x'), title: '' })).toEqual({ v: 1, t: 'unknown', h: 1 });
    expect(enc({ ...op(5, ''), md: '' })).toEqual({ v: 1, t: 'unknown', h: 1 });
    expect(enc({ ...op(5, 'x'), op: 'del' })).toEqual({ v: 1, t: 'unknown', h: 1 });
    expect(enc(op(5, 'я'.repeat(MAX_BODY_BYTES / 2 + 1)))).toEqual({ v: 1, t: 'unknown', h: 1 });
  });
});
