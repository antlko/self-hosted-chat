import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../../app/state';
import type { ChatSummary, MessageView } from '../../../engine';
import { setDict } from '../../../i18n';
import en from '../../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../../ui/overlays';
import { PollCard, placeMenu } from './PollCard';
import { PollEditor } from './PollEditor';
import { TodoCard } from './TodoCard';
import { TodoEditor } from './TodoEditor';

const sync = vi.hoisted(() => ({
  todo: null as unknown,
  poll: null as unknown,
  check: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
  addItems: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
  vote: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
  endPoll: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
  setTodo: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
  retry: vi.fn(async () => undefined),
}));
vi.mock('../sync', () => ({
  subscribe: (_c: string, cb: (c: unknown) => void) => {
    cb({ todo: () => sync.todo, poll: () => sync.poll });
    return () => undefined;
  },
  check: sync.check,
  addItems: sync.addItems,
  vote: sync.vote,
  endPoll: sync.endPoll,
  setTodo: sync.setTodo,
  retry: sync.retry,
}));

const chat = { chatId: 'c', kind: 'group', state: 'active', members: [{ userId: 'me', name: 'Me', self: true }, { userId: 'u', name: 'Alice' }] } as unknown as ChatSummary;
const sendTodo = vi.fn(async (...args: unknown[]) => (void args, 'id'));
const sendPoll = vi.fn(async (...args: unknown[]) => (void args, 'id'));
beforeEach(() => {
  setDict(en, 'en');
  for (const f of [sendTodo, sendPoll, sync.check, sync.addItems, sync.vote, sync.endPoll, sync.setTodo]) f.mockClear();
  setEngineForTests({ getChat: () => chat, sendTodo, sendPoll } as never);
});
afterEach(cleanup);

const active = () => document.activeElement as HTMLElement;
const type = (el: HTMLElement, v: string) => fireEvent.input(el, { target: { value: v } });
const rows = () => [...document.querySelectorAll<HTMLInputElement>('.cd-row .cd-in')];

describe('checklist editor', () => {
  it('Enter in the title moves to the first row; Enter adds a row below and focuses it; Enter on an empty last row focuses Save', async () => {
    const close = vi.fn();
    render(<TodoEditor chatId="c" close={close} />);
    const title = screen.getByLabelText('Title (optional)');
    await waitFor(() => expect(active()).toBe(title));
    type(title, 'Groceries');
    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(active()).toBe(rows()[0]));
    expect(rows()[0]!.getAttribute('enterkeyhint')).toBe('next');
    type(rows()[0]!, 'Milk');
    fireEvent.keyDown(rows()[0]!, { key: 'Enter' });
    await waitFor(() => expect(rows()).toHaveLength(2));
    await waitFor(() => expect(active()).toBe(rows()[1]));
    fireEvent.keyDown(rows()[1]!, { key: 'Enter' }); // empty last row
    await waitFor(() => expect(active()).toBe(screen.getByRole('button', { name: 'Save' })));
    expect(rows()).toHaveLength(2);
  });

  it('Backspace on an empty row removes it and puts the caret at the end of the previous row', async () => {
    render(<TodoEditor chatId="c" close={vi.fn()} />);
    type(rows()[0]!, 'Milk');
    fireEvent.keyDown(rows()[0]!, { key: 'Enter' });
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.keyDown(rows()[1]!, { key: 'Backspace' });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(active()).toBe(rows()[0]));
    expect(rows()[0]!.selectionStart).toBe(4);
    fireEvent.keyDown(rows()[0]!, { key: 'Backspace' }); // the only row stays
    expect(rows()).toHaveLength(1);
  });

  it('a multi-line paste becomes one row per line', async () => {
    render(<TodoEditor chatId="c" close={vi.fn()} />);
    fireEvent.paste(rows()[0]!, { clipboardData: { getData: () => 'Eggs\n\n  Bread \r\nTea' } });
    await waitFor(() => expect(rows().map((r) => r.value)).toEqual(['Eggs', 'Bread', 'Tea']));
  });

  it('Save needs one item, sends the checklist with fresh ids and the switch, then closes', async () => {
    const close = vi.fn();
    render(<TodoEditor chatId="c" close={close} />);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    type(screen.getByLabelText('Title (optional)'), ' Trip ');
    type(rows()[0]!, 'Passport');
    expect(save.disabled).toBe(false);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('true'); // others can tick by default
    fireEvent.click(sw);
    fireEvent.click(save);
    await waitFor(() => expect(close).toHaveBeenCalled());
    const [chatId, body] = sendTodo.mock.calls[0]! as [string, { title: string; items: { id: string; text: string }[]; shared: boolean }];
    expect(chatId).toBe('c');
    expect(body.title).toBe('Trip');
    expect(body.shared).toBe(false);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.id).toMatch(/^[a-z0-9]{1,8}$/);
  });

  it('Ctrl+Enter saves', async () => {
    const close = vi.fn();
    render(<TodoEditor chatId="c" close={close} />);
    type(rows()[0]!, 'x');
    fireEvent.keyDown(rows()[0]!, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(sendTodo).toHaveBeenCalled());
  });

  it('closing with content asks to discard; without content closes at once', async () => {
    const close = vi.fn();
    render(<TodoEditor chatId="c" close={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledTimes(1);
    type(rows()[0]!, 'x');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rows()[0]!.value).toBe('x');
    fireEvent.keyDown(rows()[0]!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(close).toHaveBeenCalledTimes(2);
    expect(sendTodo).not.toHaveBeenCalled();
  });

  it('the title is prefilled from `/todo Groceries`', () => {
    render(<TodoEditor chatId="c" title="Groceries" close={vi.fn()} />);
    expect((screen.getByLabelText('Title (optional)') as HTMLInputElement).value).toBe('Groceries');
  });

  it('edit mode keeps the ids of existing rows (set)', async () => {
    const close = vi.fn();
    const msg = { chatId: 'c', clientMsgId: 'm' } as MessageView;
    render(<TodoEditor chatId="c" close={close} edit={{ msg, title: 'T', items: [{ id: 'a1', text: 'One' }] }} />);
    expect(screen.queryByRole('switch')).toBeNull();
    type(rows()[0]!, 'One!');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sync.setTodo).toHaveBeenCalled());
    expect(sync.setTodo.mock.calls[0]![2]).toEqual({ title: 'T', items: [{ id: 'a1', text: 'One!' }] });
  });
});

describe('poll editor', () => {
  it('needs a question and two options, sends them, supports multiple answers', async () => {
    const close = vi.fn();
    render(<PollEditor chatId="c" q="Dinner?" close={close} />);
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    type(rows()[0]!, 'Pizza');
    expect(send.disabled).toBe(true);
    type(rows()[1]!, 'Sushi');
    expect(send.disabled).toBe(false);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(send);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(sendPoll.mock.calls[0]![1]).toEqual({ q: 'Dinner?', opts: ['Pizza', 'Sushi'], multi: true });
  });
  it('keeps two rows (Backspace on an empty row does not go below 2)', async () => {
    render(<PollEditor chatId="c" close={vi.fn()} />);
    fireEvent.keyDown(rows()[1]!, { key: 'Backspace' });
    expect(rows()).toHaveLength(2);
  });
});

const msg = (kind: 'todo' | 'poll', body: unknown, over: Partial<MessageView> = {}): MessageView => ({ key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'm1', senderUserId: 'u', outgoing: false, ts: 1, kind, body, state: 'ok', ...over }) as unknown as MessageView;

describe('checklist card', () => {
  const view = (over = {}) => ({ title: 'Groceries', items: [{ id: 'a', text: 'Milk', checked: true, by: 'u' }, { id: 'b', text: 'Eggs', checked: false }], done: 1, total: 2, author: 'u', shared: true, canEdit: false, canTick: true, pending: false, failed: false, ...over });
  const m = msg('todo', { v: 1, t: 'todo', title: 'Groceries', items: [{ id: 'a', text: 'Milk' }, { id: 'b', text: 'Eggs' }], shared: true });
  it('shows progress, state and who ticked; a tap ticks through Cards.check', async () => {
    sync.todo = view();
    render(<TodoCard msg={m} />);
    await waitFor(() => screen.getByText('1/2'));
    const rowsEl = screen.getAllByRole('checkbox');
    expect(rowsEl.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(document.querySelector('.tc-by')).toBeTruthy();
    fireEvent.click(rowsEl[1]!);
    await waitFor(() => expect(sync.check).toHaveBeenCalledWith('c', m, 'b', true));
  });
  it('a viewer who may not tick gets no add button and no check calls', async () => {
    sync.todo = view({ canTick: false });
    render(<TodoCard msg={m} />);
    await waitFor(() => screen.getByText('1/2'));
    expect(screen.queryByText(/Add item/)).toBeNull();
    fireEvent.click(screen.getAllByRole('checkbox')[1]!);
    expect(sync.check).not.toHaveBeenCalled();
  });
  it('Add item: Enter sends the row and keeps the field for the next one', async () => {
    sync.todo = view();
    render(<TodoCard msg={m} />);
    fireEvent.click(await screen.findByText(/Add item/));
    const input = await screen.findByLabelText('New item');
    type(input, 'Tea');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(sync.addItems).toHaveBeenCalledWith('c', m, ['Tea']));
  });
  it('the author gets the edit button; a refused tick shows retry', async () => {
    sync.todo = view({ canEdit: true, failed: true });
    render(<TodoCard msg={m} />);
    expect(await screen.findByRole('button', { name: 'Edit checklist' })).toBeTruthy();
    fireEvent.click(screen.getByText('Not sent. Tap to retry'));
    await waitFor(() => expect(sync.retry).toHaveBeenCalledWith('c'));
  });
});

describe('poll card', () => {
  const body = { v: 1, t: 'poll', q: 'Dinner?', opts: ['Pizza', 'Sushi'], multi: false };
  const pv = (over = {}) => ({ q: 'Dinner?', multi: false, opts: [{ text: 'Pizza', count: 0, voters: [], pct: 0, mine: false }, { text: 'Sushi', count: 0, voters: [], pct: 0, mine: false }], voters: 0, closed: false, author: 'u', mine: [], showResults: false, canVote: true, canEnd: false, pending: false, failed: false, ...over });
  it('before voting there are no results; a tap votes', async () => {
    sync.poll = pv();
    const m = msg('poll', body);
    render(<PollCard msg={m} />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Sushi/ }).getAttribute('aria-disabled')).toBe('false'));
    expect(document.querySelector('.pc-pct')?.textContent).toBe(''); // no results yet: the percentage slot is empty (and hidden)
    fireEvent.click(screen.getByRole('radio', { name: /Sushi/ }));
    await waitFor(() => expect(sync.vote).toHaveBeenCalledWith('c', m, [1]));
  });
  it('after voting: bars, percentages, voters, take back', async () => {
    sync.poll = pv({ voters: 2, mine: [0], showResults: true, opts: [{ text: 'Pizza', count: 2, voters: ['u', 'me'], pct: 100, mine: true }, { text: 'Sushi', count: 0, voters: [], pct: 0, mine: false }] });
    const m = msg('poll', body);
    render(<PollCard msg={m} />);
    await screen.findByText('100%');
    expect(document.querySelector('.pc-ppl')).toBeTruthy();
    // after voting there are no radio / checkbox controls; the 3-dots menu holds Revote and Take back vote
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Poll actions' }));
    expect(screen.getByRole('menuitem', { name: 'Revote' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Take back vote' }));
    await waitFor(() => expect(sync.vote).toHaveBeenCalledWith('c', m, []));
  });
  it('Revote brings the choice controls back; the next choice replaces the vote (single choice)', async () => {
    sync.poll = pv({ voters: 2, mine: [0], showResults: true, opts: [{ text: 'Pizza', count: 2, voters: ['u', 'me'], pct: 100, mine: true }, { text: 'Sushi', count: 0, voters: [], pct: 0, mine: false }] });
    const m = msg('poll', body);
    render(<PollCard msg={m} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poll actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revote' }));
    expect(sync.vote).not.toHaveBeenCalled(); // nothing is withdrawn by opening the choice
    const sushi = await screen.findByRole('radio', { name: /Sushi/ });
    expect(screen.getByRole('radio', { name: /Pizza/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sushi);
    await waitFor(() => expect(sync.vote).toHaveBeenCalledWith('c', m, [1]));
    await waitFor(() => expect(screen.queryByRole('radio')).toBeNull()); // back to results only
  });
  it('Revote with multiple answers: tick, then Vote sends the whole new ballot; Cancel leaves the vote alone', async () => {
    sync.poll = pv({ multi: true, voters: 1, mine: [0], showResults: true, opts: [{ text: 'Pizza', count: 1, voters: ['me'], pct: 100, mine: true }, { text: 'Sushi', count: 0, voters: [], pct: 0, mine: false }] });
    const m = msg('poll', { ...body, multi: true });
    render(<PollCard msg={m} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poll actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revote' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Sushi/ }));
    expect(sync.vote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await waitFor(() => expect(sync.vote).toHaveBeenCalledWith('c', m, [0, 1]));
    fireEvent.click(screen.getByRole('button', { name: 'Poll actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revote' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  });
  it('the 3-dots menu: focus on the first item, arrows / Home / End, Esc and Tab close and return focus to the button', async () => {
    sync.poll = pv({ canEnd: true, voters: 1, mine: [0], showResults: true });
    render(<PollCard msg={msg('poll', body, { outgoing: true })} />);
    const btn = await screen.findByRole('button', { name: 'Poll actions' });
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const items = screen.getAllByRole('menuitem');
    expect(items.length).toBe(3);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Tab' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revote' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
  it('an outside pointerdown closes the menu', async () => {
    sync.poll = pv({ canEnd: true });
    render(<PollCard msg={msg('poll', body, { outgoing: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poll actions' }));
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
  it('placeMenu flips downward without room above and nudges inside the viewport', () => {
    const m = { left: 100, right: 260, width: 160, height: 120 };
    const view = { top: 0, bottom: innerHeight, width: innerWidth };
    expect(placeMenu({ top: 400, bottom: 424 }, m, view)).toEqual({ down: false, dx: 0 });
    expect(placeMenu({ top: 40, bottom: 64 }, m, view).down).toBe(true);
    expect(placeMenu({ top: 40, bottom: 64 }, m, { ...view, top: 30 }).down).toBe(true); // the list starts under the header
    expect(placeMenu({ top: 400, bottom: 424 }, m, { ...view, top: 350 }).down).toBe(true);
    expect(placeMenu({ top: 10, bottom: innerHeight - 4 }, m, view).down).toBe(false); // no room below either: stay up
    expect(placeMenu({ top: 400, bottom: 424 }, { ...m, left: -20, right: 140 }, view).dx).toBe(28);
    expect(placeMenu({ top: 400, bottom: 424 }, { ...m, left: innerWidth - 100, right: innerWidth + 60 }, view).dx).toBe(-68);
  });
  it('a closed poll has no controls and no menu for a plain member', async () => {
    sync.poll = pv({ closed: true, mine: [0], showResults: true, canVote: false });
    render(<PollCard msg={msg('poll', body)} />);
    await screen.findByText('Poll closed');
    expect(screen.queryByRole('button', { name: 'Poll actions' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });
  it('the author closes the poll after a confirmation', async () => {
    sync.poll = pv({ canEnd: true });
    const m = msg('poll', body, { outgoing: true });
    initOverlays();
    render(
      <>
        <PollCard msg={m} />
        <OverlayHost />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Poll actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close poll' }));
    expect(sync.endPoll).not.toHaveBeenCalled();
    const dlg = await screen.findByRole('dialog', { name: 'Close this poll?' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close poll' }));
    await waitFor(() => expect(sync.endPoll).toHaveBeenCalled());
    await waitFor(() => expect(overlays.value).toHaveLength(0));
  });
  it('multiple answers need the Vote button', async () => {
    sync.poll = pv({ multi: true });
    const m = msg('poll', { ...body, multi: true });
    render(<PollCard msg={m} />);
    const a = await screen.findByRole('checkbox', { name: /Pizza/ });
    await waitFor(() => expect(a.getAttribute('aria-disabled')).toBe('false'));
    fireEvent.click(a);
    fireEvent.click(screen.getByRole('checkbox', { name: /Sushi/ }));
    expect(sync.vote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await waitFor(() => expect(sync.vote).toHaveBeenCalledWith('c', m, [0, 1]));
  });
});

describe('hostile text', () => {
  const hostile = ['‮exe.txt', 'x'.repeat(5000), '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '**bold** [l](javascript:alert(1)) `c`', '</div><b>x</b>', '\u0000​⁦'];
  it('checklist rows, title and poll texts are plain text nodes: no elements are made from them', async () => {
    sync.todo = { title: hostile[2], items: hostile.map((text, i) => ({ id: `i${i}`, text, checked: false })), done: 0, total: hostile.length, author: 'u', shared: true, canEdit: false, canTick: true, pending: false, failed: false };
    const m = msg('todo', { v: 1, t: 'todo', title: hostile[2], items: hostile.map((text, i) => ({ id: `i${i}`, text })), shared: true });
    const { container } = render(<TodoCard msg={m} />);
    await waitFor(() => expect(container.querySelectorAll('.tc-row')).toHaveLength(hostile.length));
    expect(container.querySelector('img,script,b,a,code,strong,div div div div')).toBeNull();
    const texts = [...container.querySelectorAll('.tc-text')].map((e) => e.textContent);
    expect(texts).toEqual(hostile);
    expect(container.querySelector('.tc-title')!.textContent).toBe(hostile[2]);
    cleanup();
    sync.poll = { q: hostile[3], multi: false, opts: hostile.slice(0, 3).map((text) => ({ text, count: 0, voters: [], pct: 0, mine: false })), voters: 0, closed: false, author: 'u', mine: [], showResults: false, canVote: true, canEnd: false, pending: false, failed: false };
    const pm = msg('poll', { v: 1, t: 'poll', q: hostile[3], opts: hostile.slice(0, 3), multi: false });
    const r2 = render(<PollCard msg={pm} />);
    await waitFor(() => expect(r2.container.querySelectorAll('.pc-opt')).toHaveLength(3));
    expect(r2.container.querySelector('img,script,b,a')).toBeNull();
    expect(r2.container.querySelector('.pc-q')!.textContent).toBe(hostile[3]);
  });
  it('a huge unbroken string wraps instead of widening the card (overflow-wrap rule is in the stylesheet)', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(`${__dirname}/cards.css`, 'utf8');
    expect(css).toMatch(/\.tc-text \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.pc-text \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.pc-q \{[^}]*overflow-wrap: anywhere/);
  });
});
