import { describe, expect, it } from 'vitest';
import { CARD_KINDS, DELETABLE, EVENT_KINDS, FORWARDABLE, MAX_BODY_BYTES, PINNABLE, PREVIEWABLE, QUOTABLE, REACTABLE, decodeBody, encodeBody, isHiddenRow, mediaIdsOf, previewOf, type MessageBody } from './body';
import { enc } from './text';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const parse = (o: unknown) => decodeBody(enc.encode(typeof o === 'string' ? o : JSON.stringify(o)));
const UNKNOWN = { v: 1, t: 'unknown' };
const media = { mediaId: ID, key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', size: 1000 };
const todo = { v: 1, t: 'todo', title: 'Groceries', items: [{ id: 'a1', text: 'milk' }, { id: 'b2', text: 'eggs' }], shared: true };
const op = { v: 1, t: 'todo_op', id: ID, from: 'u-1', at: 5, h: 1 };
const poll = { v: 1, t: 'poll', q: 'Lunch?', opts: ['pizza', 'sushi'], multi: false };
const vote = { v: 1, t: 'vote', id: ID, from: 'u-1', at: 5, h: 1 };
const article = { v: 1, t: 'article', title: 'T', md: '# Hello' };
const vnote = { v: 1, t: 'vnote', ...media, duration: 12.5, side: 480 };
const reply = { id: ID, from: 'u-2' };

describe('todo', () => {
  it('decodes a valid checklist and copies only the known keys', () => {
    expect(parse(todo)).toEqual(todo);
    expect(parse({ ...todo, title: '' })).toMatchObject({ t: 'todo', title: '' });
    expect(parse({ ...todo, junk: 1, items: [{ id: 'a1', text: 'x', extra: 1 }] })).toEqual({ ...todo, items: [{ id: 'a1', text: 'x' }] });
    expect(parse({ ...todo, reply, fwd: { name: 'Eve' } })).toMatchObject({ reply, fwd: { name: 'Eve' } });
    expect(parse({ ...todo, reply: { id: 'bad', from: 'x' } })).toEqual(todo); // a malformed reply is dropped, the card is kept
  });
  it.each([
    ['no items', { items: [] }],
    ['51 items', { items: Array.from({ length: 51 }, (_, i) => ({ id: `i${i}`, text: 'x' })) }],
    ['duplicate ids', { items: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] }],
    ['id too long', { items: [{ id: 'abcdefghi', text: 'x' }] }],
    ['id uppercase', { items: [{ id: 'AB', text: 'x' }] }],
    ['id empty', { items: [{ id: '', text: 'x' }] }],
    ['text empty', { items: [{ id: 'a', text: '' }] }],
    ['text 201', { items: [{ id: 'a', text: 'x'.repeat(201) }] }],
    ['item not an object', { items: ['x'] }],
    ['title 201', { title: 'x'.repeat(201) }],
    ['title number', { title: 5 }],
    ['shared missing', { shared: undefined }],
    ['shared string', { shared: 'true' }],
    ['items object', { items: { length: 1 } }],
  ])('rejects %s as unknown', (_n, patch) => {
    expect(parse({ ...todo, ...patch })).toEqual(UNKNOWN);
  });
  it('accepts the caps exactly', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`.padEnd(8, 'z'), text: 'x'.repeat(200) }));
    expect(parse({ ...todo, title: 'x'.repeat(200), items })).toMatchObject({ t: 'todo' });
  });
  it('__proto__ keys are never copied', () => {
    const b = parse('{"v":1,"t":"todo","title":"","shared":false,"items":[{"id":"a","text":"b","__proto__":{"x":1}}],"__proto__":{"polluted":1}}') as never;
    expect(Object.keys(b)).toEqual(['v', 't', 'title', 'items', 'shared']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('todo_op', () => {
  it('decodes check, add and set', () => {
    const check = { ...op, op: 'check', item: 'a1', on: true };
    const add = { ...op, op: 'add', items: [{ id: 'n1', text: 'bread' }] };
    const set = { ...op, op: 'set', title: 'T', items: [{ id: 'a1', text: 'milk' }] };
    for (const b of [check, add, set]) expect(parse(b)).toEqual(b);
    expect(parse({ ...check, x: 1, zzz: [] })).toEqual(check);
  });
  it.each([
    ['h missing', { h: undefined, op: 'check', item: 'a', on: true }],
    ['h not 1', { h: 2, op: 'check', item: 'a', on: true }],
    ['bad id', { id: 'nope', op: 'check', item: 'a', on: true }],
    ['bad from', { from: 'a b', op: 'check', item: 'a', on: true }],
    ['from empty', { from: '', op: 'check', item: 'a', on: true }],
    ['at negative', { at: -1, op: 'check', item: 'a', on: true }],
    ['at float', { at: 1.5, op: 'check', item: 'a', on: true }],
    ['unknown op', { op: 'remove', item: 'a' }],
    ['no op', {}],
    ['check item bad', { op: 'check', item: 'A!', on: true }],
    ['check on string', { op: 'check', item: 'a', on: 'yes' }],
    ['add empty', { op: 'add', items: [] }],
    ['add 11', { op: 'add', items: Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, text: 'x' })) }],
    ['add duplicate', { op: 'add', items: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] }],
    ['set empty', { op: 'set', title: '', items: [] }],
    ['set 101', { op: 'set', title: '', items: Array.from({ length: 101 }, (_, i) => ({ id: `i${i}`, text: 'x' })) }],
    ['set title 201', { op: 'set', title: 'x'.repeat(201), items: [{ id: 'a', text: 'x' }] }],
    ['set title missing', { op: 'set', items: [{ id: 'a', text: 'x' }] }],
  ])('rejects %s; a malformed event that asked to stay hidden stays hidden', (_n, patch) => {
    const b = parse({ ...op, ...patch });
    expect(b).toEqual('h' in patch ? { v: 1, t: 'unknown' } : { v: 1, t: 'unknown', h: 1 });
  });
  it('set with 100 items is valid', () => {
    expect(parse({ ...op, op: 'set', title: '', items: Array.from({ length: 100 }, (_, i) => ({ id: `i${i}`, text: 'x' })) })).toMatchObject({ t: 'todo_op', op: 'set' });
  });
});

describe('poll', () => {
  it('decodes, keeps reply, never copies fwd', () => {
    expect(parse(poll)).toEqual(poll);
    expect(parse({ ...poll, reply, fwd: { name: 'Eve' } })).toEqual({ ...poll, reply });
    expect(parse({ ...poll, multi: true, extra: 1 })).toEqual({ ...poll, multi: true });
  });
  it.each([
    ['q empty', { q: '' }],
    ['q 301', { q: 'x'.repeat(301) }],
    ['1 option', { opts: ['a'] }],
    ['11 options', { opts: Array.from({ length: 11 }, () => 'a') }],
    ['empty option', { opts: ['a', ''] }],
    ['option 101', { opts: ['a', 'x'.repeat(101)] }],
    ['option number', { opts: ['a', 2] }],
    ['opts string', { opts: 'ab' }],
    ['multi missing', { multi: undefined }],
    ['multi 1', { multi: 1 }],
  ])('rejects %s', (_n, patch) => {
    expect(parse({ ...poll, ...patch })).toEqual(UNKNOWN);
  });
  it('accepts 10 options and the length caps', () => {
    expect(parse({ ...poll, q: 'x'.repeat(300), opts: Array.from({ length: 10 }, () => 'x'.repeat(100)) })).toMatchObject({ t: 'poll' });
  });
});

describe('vote', () => {
  it('decodes ballots, take-backs and the close', () => {
    for (const b of [{ ...vote, ch: [0, 2] }, { ...vote, ch: [] }, { ...vote, end: true }]) expect(parse(b)).toEqual(b);
    expect(parse({ ...vote, ch: [1], junk: 1 })).toEqual({ ...vote, ch: [1] });
  });
  it.each([
    ['neither', {}],
    ['both', { ch: [0], end: true }],
    ['end false', { end: false }],
    ['end 1', { end: 1 }],
    ['duplicate index', { ch: [1, 1] }],
    ['negative index', { ch: [-1] }],
    ['index 10', { ch: [10] }],
    ['index float', { ch: [0.5] }],
    ['index string', { ch: ['0'] }],
    ['11 indexes', { ch: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0] }],
    ['ch not an array', { ch: 0 }],
    ['bad id', { id: 'x', ch: [0] }],
    ['bad at', { at: 'now', ch: [0] }],
  ])('rejects %s as a hidden unknown', (_n, patch) => {
    expect(parse({ ...vote, ...patch })).toEqual({ v: 1, t: 'unknown', h: 1 });
  });
  it('without h:1 a vote is not valid and draws as a plain unsupported row', () => {
    expect(parse({ ...vote, h: undefined, ch: [0] })).toEqual(UNKNOWN);
  });
});

describe('article', () => {
  it('decodes and keeps reply / fwd', () => {
    expect(parse(article)).toEqual(article);
    expect(parse({ ...article, reply, fwd: { name: 'Eve' } })).toMatchObject({ reply, fwd: { name: 'Eve' } });
  });
  it.each([
    ['title empty', { title: '' }],
    ['title 201', { title: 'x'.repeat(201) }],
    ['md empty', { md: '' }],
    ['md 50001', { md: 'x'.repeat(50_001) }],
    ['md number', { md: 5 }],
  ])('rejects %s', (_n, patch) => {
    expect(parse({ ...article, ...patch })).toEqual(UNKNOWN);
  });
  it('accepts 50000 units, and refuses a body over MAX_BODY_BYTES', () => {
    expect(parse({ ...article, md: 'x'.repeat(50_000) })).toMatchObject({ t: 'article' });
    // 50 000 UTF-16 units of 2-byte characters is 100 000 bytes: over the body cap although within the unit cap
    expect(enc.encode(JSON.stringify({ ...article, md: 'é'.repeat(50_000) })).length).toBeGreaterThan(MAX_BODY_BYTES);
    expect(parse({ ...article, md: 'é'.repeat(50_000) })).toEqual(UNKNOWN);
  });
});

describe('vnote', () => {
  it('decodes, keeps extras, mediaIdsOf and previewOf see it', () => {
    const b = parse({ ...vnote, thumb: 'AAAA', reply }) as MessageBody;
    expect(b).toMatchObject({ t: 'vnote', duration: 12.5, side: 480, mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', thumb: 'AAAA', reply });
    expect(mediaIdsOf(b)).toEqual([ID]);
    expect(previewOf(b)).toBe('0:12');
  });
  it.each([
    ['audio mime', { mime: 'audio/webm' }],
    ['image mime', { mime: 'image/jpeg' }],
    ['video/ogg', { mime: 'video/ogg' }],
    ['mp4 with junk', { mime: 'video/mp4x' }],
    ['size too big', { size: 24 * 1024 * 1024 + 1 }],
    ['size zero', { size: 0 }],
    ['duration 151', { duration: 151 }],
    ['duration negative', { duration: -1 }],
    ['duration string', { duration: '5' }],
    ['side 95', { side: 95 }],
    ['side 721', { side: 721 }],
    ['side float', { side: 480.5 }],
    ['bad key', { key: 'short' }],
    ['bad media id', { mediaId: 'nope' }],
    ['thumb bad chars', { thumb: '<img>' }],
  ])('rejects %s', (_n, patch) => {
    expect(parse({ ...vnote, ...patch })).toEqual(UNKNOWN);
  });
  it('accepts the caps exactly and plain mp4 / webm', () => {
    expect(parse({ ...vnote, size: 24 * 1024 * 1024, duration: 150, side: 720, mime: 'video/webm' })).toMatchObject({ t: 'vnote' });
    expect(parse({ ...vnote, side: 96, duration: 0, mime: 'video/webm;codecs=vp8,opus' })).toMatchObject({ t: 'vnote' });
  });
});

describe('hidden unknown (h:1)', () => {
  it('a future kind that sends h:1 stays hidden; without it (or with another value) it draws "unsupported"', () => {
    expect(parse({ v: 1, t: 'future', h: 1, x: 5 })).toEqual({ v: 1, t: 'unknown', h: 1 });
    expect(parse({ v: 1, t: 'future' })).toEqual(UNKNOWN);
    for (const h of [0, 2, true, '1', null]) expect(parse({ v: 1, t: 'future', h })).toEqual(UNKNOWN);
  });
  it('isHiddenRow: control rows, events and h:1 unknowns; tombstones and ordinary unknowns are not hidden', () => {
    expect(isHiddenRow({ kind: 'delete' })).toBe(true);
    expect(isHiddenRow({ kind: 'reaction' })).toBe(true);
    expect(isHiddenRow({ kind: 'todo_op' })).toBe(true);
    expect(isHiddenRow({ kind: 'vote' })).toBe(true);
    expect(isHiddenRow({ kind: 'article_op' })).toBe(true);
    expect(isHiddenRow({ kind: 'unknown', body: { v: 1, t: 'unknown', h: 1 } })).toBe(true);
    expect(isHiddenRow({ kind: 'unknown', body: { v: 1, t: 'unknown' } })).toBe(false);
    expect(isHiddenRow({ kind: 'unknown', body: null })).toBe(false);
    expect(isHiddenRow({ kind: 'todo' })).toBe(false);
    expect(isHiddenRow({ kind: 'pin' })).toBe(false);
  });
});

describe('kind sets', () => {
  const cards = ['todo', 'poll', 'article', 'vnote'] as const;
  it('visible cards are previewable, deletable, reactable, pinnable and quotable; events are none of those', () => {
    for (const k of cards) for (const set of [PREVIEWABLE, DELETABLE, REACTABLE, PINNABLE, QUOTABLE, CARD_KINDS]) expect(set.has(k), k).toBe(true);
    for (const k of ['todo_op', 'vote', 'article_op'] as const) for (const set of [PREVIEWABLE, DELETABLE, REACTABLE, PINNABLE, QUOTABLE, FORWARDABLE, CARD_KINDS]) expect(set.has(k), k).toBe(false);
    expect([...EVENT_KINDS].sort()).toEqual(['article_op', 'todo_op', 'vote']);
  });
  it('a poll is not forwardable, the other cards are', () => {
    expect(FORWARDABLE.has('poll')).toBe(false);
    for (const k of ['todo', 'article', 'vnote', 'text', 'photo', 'file', 'voice'] as const) expect(FORWARDABLE.has(k), k).toBe(true);
  });
  it('previewOf: title / q / title / duration; events none', () => {
    expect(previewOf(parse(todo) as MessageBody)).toBe('Groceries');
    expect(previewOf(parse({ ...todo, title: '' }) as MessageBody)).toBe('');
    expect(previewOf(parse(poll) as MessageBody)).toBe('Lunch?');
    expect(previewOf(parse(article) as MessageBody)).toBe('T');
    expect(previewOf(parse({ ...vnote, duration: 75 }) as MessageBody)).toBe('1:15');
    expect(previewOf(parse({ ...op, op: 'check', item: 'a', on: true }) as MessageBody)).toBe('');
    expect(previewOf(parse({ ...poll, q: 'x'.repeat(300) }) as MessageBody).length).toBe(140);
  });
  it('encode / decode round trips every card body', () => {
    for (const b of [todo, poll, article, vnote, { ...op, op: 'check', item: 'a', on: false }, { ...vote, ch: [1] }]) expect(decodeBody(encodeBody(b as never))).toEqual(b);
  });
});
