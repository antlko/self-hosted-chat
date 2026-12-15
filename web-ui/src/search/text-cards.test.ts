import { describe, expect, it } from 'vitest';
import { ARTICLE_INDEX_CHARS, textOfBody } from './text';

describe('textOfBody: cards (ADR-015)', () => {
  it('checklist: title and every item; poll: question and options; article: title and the first 20000 characters', () => {
    expect(textOfBody({ t: 'todo', title: 'Groceries', items: [{ id: 'a', text: 'milk' }, { id: 'b', text: 'eggs' }], shared: true })).toBe('Groceries milk eggs');
    expect(textOfBody({ t: 'todo', title: '', items: [{ id: 'a', text: 'milk' }], shared: false })).toBe('milk');
    expect(textOfBody({ t: 'poll', q: 'Lunch?', opts: ['pizza', 'sushi'], multi: false })).toBe('Lunch? pizza sushi');
    const md = 'x'.repeat(ARTICLE_INDEX_CHARS) + 'TAIL';
    const t = textOfBody({ t: 'article', title: 'Notes', md })!;
    expect(t.startsWith('Notes xxx')).toBe(true);
    expect(t).not.toContain('TAIL');
    expect(t.length).toBe('Notes '.length + ARTICLE_INDEX_CHARS);
  });
  it('round video and the hidden event rows have no text; garbage never throws', () => {
    expect(textOfBody({ t: 'vnote', duration: 3 })).toBeNull();
    expect(textOfBody({ t: 'todo_op', op: 'check', item: 'a', on: true })).toBeNull();
    expect(textOfBody({ t: 'vote', ch: [1] })).toBeNull();
    expect(textOfBody({ t: 'todo', items: 'x' })).toBeNull();
    expect(textOfBody({ t: 'todo', title: 5, items: [null, 3, { text: 'ok' }] })).toBe('ok');
    expect(textOfBody({ t: 'poll', q: 5 })).toBeNull();
    expect(textOfBody({ t: 'poll', q: 'q', opts: 'x' })).toBe('q');
    expect(textOfBody({ t: 'article', title: 'x', md: 5 })).toBeNull();
  });
});
