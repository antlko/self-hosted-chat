import { describe, expect, it } from 'vitest';
import { MAX_ROWS, parseCommand, type CmdDef } from './parse';

const cmds: CmdDef[] = [
  { id: 'file', cmd: 'file' },
  { id: 'todo', cmd: 'todo', aliases: ['checklist'] },
  { id: 'poll', cmd: 'vote', aliases: ['poll'] },
  { id: 'article', cmd: 'article' },
  { id: 'transfer', cmd: 'transfer' },
];
const ids = (v: string, caret = v.length, list = cmds, dismissed = false) => parseCommand(v, caret, list, dismissed)?.matches.map((m) => m.action.id) ?? null;

describe('parseCommand: when the popup opens', () => {
  const open: [string, string[]][] = [
    ['/', ['file', 'todo', 'poll', 'article', 'transfer']],
    ['/f', ['file']],
    ['/fi', ['file']],
    ['/file', ['file']],
    ['/t', ['todo', 'transfer']],
    ['/to', ['todo']],
    ['/c', ['todo']], // alias prefix
    ['/check', ['todo']],
    ['/v', ['poll']],
    ['/po', ['poll']], // alias prefix
    ['/a', ['article']],
    ['/todo ', ['todo']], // exact word + space: args mode
    ['/todo Groceries', ['todo']],
    ['/checklist Groceries for Sunday', ['todo']],
    ['/vote\tLunch?', ['poll']],
    ['/file x', ['file']],
  ];
  it.each(open)('%j -> %j', (v, want) => expect(ids(v)).toEqual(want));
});

describe('parseCommand: ordinary text', () => {
  const literal = [
    '',
    'hello',
    ' /file', // leading space
    '//file',
    'see /file',
    '/File', // capital letters
    '/x', // nothing starts with x
    '/fil3',
    '/fi hello', // a space after a PARTIAL word: literal, never "run /file"
    '/ hello',
    '/todo\nGroceries', // a second line
    '/todo\n',
    '/file/x',
    '/путь',
    '\\file',
  ];
  it.each(literal)('%j is literal', (v) => expect(ids(v)).toBeNull());
  it('the caret before the slash is literal', () => expect(ids('/fi', 0)).toBeNull());
  it('a dismissed popup is literal', () => expect(ids('/fi', 3, cmds, true)).toBeNull());
  it('no available commands = literal', () => expect(ids('/fi', 3, [])).toBeNull());
  it('only available commands match', () =>
    expect(
      ids(
        '/t',
        2,
        cmds.filter((c) => c.id !== 'todo'),
      ),
    ).toEqual(['transfer']));
});

describe('parseCommand: result', () => {
  it('args are trimmed and the alias that matched is reported', () => {
    const p = parseCommand('/checklist   Groceries  ', 24, cmds)!;
    expect(p.args).toBe('Groceries');
    expect(p.exact?.action.id).toBe('todo');
    expect(p.matches[0]!.name).toBe('checklist');
  });
  it('a partial token reports no exact match and no args', () => {
    const p = parseCommand('/to', 3, cmds)!;
    expect(p.exact).toBeNull();
    expect(p.args).toBe('');
    expect(p.token).toBe('to');
    expect(p.matches[0]!.name).toBe('todo');
  });
  it('shows the command word, not the alias, when the command itself matches', () =>
    expect(parseCommand('/t', 2, cmds)!.matches.map((m) => m.name)).toEqual(['todo', 'transfer']));
  it(`never lists more than ${MAX_ROWS} rows`, () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      id: `c${i}`,
      cmd: `c${i}`,
    }));
    expect(parseCommand('/c', 2, many)!.matches).toHaveLength(MAX_ROWS);
  });
  it('the highest-priority exact word wins when it is also a prefix of a longer one', () => {
    const l = [
      { id: 'a', cmd: 'to' },
      { id: 'b', cmd: 'todo' },
    ];
    const p = parseCommand('/to', 3, l)!;
    expect(p.exact?.action.id).toBe('a');
    expect(p.matches.map((m) => m.action.id)).toEqual(['a', 'b']);
  });
});
