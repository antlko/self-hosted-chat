import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import type { ChatSummary, Engine, MessageView } from '../../engine';
import { REACTIONS } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Bubble, sameMessage } from './Bubble';
import { MessageList } from './MessageList';
import { ReactionPicker } from './ReactionPicker';
import { closeMenu } from './actions';
import { MessageMenuHost } from './menuHost';
import { closePicker, openPicker, picker, reactionSig } from './reactions';
import { clearSelection, selection, startSelect } from './selection';

const HEART = '❤️';
const view = (over: Partial<MessageView> = {}): MessageView =>
  ({ key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'cm1', senderUserId: 'u', outgoing: false, ts: 1_700_000_000_000, kind: 'text', body: { v: 1, t: 'text', text: 'hello there' }, state: 'ok', ...over }) as unknown as MessageView;
const chat = { chatId: 'c', kind: 'group', state: 'active', title: 'T', members: [{ userId: 'me', name: 'Me', self: true }, { userId: 'u', name: 'Alice' }, { userId: 'v', name: 'Bob' }], blockedBy: [], unread: 0 } as unknown as ChatSummary;

const setReaction = vi.fn(async (...args: unknown[]) => (void args, 'queued' as const));
const handlers: ((type: string, p: unknown) => void)[] = [];
const emit = (type: string, p: unknown) => handlers.forEach((h) => h(type, p));
let findMessage = vi.fn(async (...args: unknown[]) => (void args, null as MessageView | null));

beforeEach(() => {
  setDict(en, 'en');
  toasts.value = [];
  setReaction.mockClear();
  setReaction.mockImplementation(async () => 'queued' as const);
  findMessage = vi.fn(async () => null);
  handlers.length = 0;
  setEngineForTests({
    getChat: () => chat,
    setReaction,
    findMessage: (c: string, id: string) => findMessage(c, id),
    loadLatest: async () => ({ messages: [view(), view({ key: 'c:2', seq: 2, clientMsgId: 'cm2' })], hasMore: false }),
    loadBefore: async () => ({ messages: [], hasMore: false }),
    subscribe: (fn: (type: string, p: unknown) => void) => {
      handlers.push(fn);
      return () => undefined;
    },
    reportViewed: vi.fn(),
  } as unknown as Engine);
});
afterEach(() => {
  cleanup();
  closeMenu(false);
  closePicker();
  clearSelection();
  vi.restoreAllMocks();
});

const withR = (reactions: MessageView['reactions'], myReaction?: MessageView['myReaction']) => view({ reactions, myReaction });
const mount = (m: MessageView) =>
  render(
    <div>
      <Bubble msg={m} first last fresh={false} sender={null} locale="en" />
      <MessageMenuHost />
      <ReactionPicker />
    </div>,
  );

describe('reaction signature and the memo comparator', () => {
  it('sameMessage notices a changed reaction (otherwise mergeLatest would keep the old object)', () => {
    const a = view();
    expect(sameMessage(a, view())).toBe(true);
    expect(sameMessage(a, withR([{ emoji: '👍', userIds: ['u'], mine: false }]))).toBe(false);
    const b = withR([{ emoji: '👍', userIds: ['u'], mine: false }]);
    expect(sameMessage(b, withR([{ emoji: '👍', userIds: ['u', 'v'], mine: false }]))).toBe(false);
    expect(sameMessage(b, withR([{ emoji: '👍', userIds: ['u'], mine: true }]))).toBe(false);
    expect(sameMessage(withR([], { emoji: '👍', pending: true }), withR([], { emoji: '👍', pending: false }))).toBe(false);
    expect(reactionSig(a)).toBe('');
  });
});

describe('chips', () => {
  const rs = [
    { emoji: '👍', userIds: ['u', 'v'], mine: false },
    { emoji: HEART, userIds: ['me'], mine: true },
  ];
  it('one chip per emoji in order, count only for several people, mine highlighted, accessible name', () => {
    const { container } = mount(withR(rs, { emoji: HEART, pending: false }));
    const chips = [...container.querySelectorAll<HTMLElement>('.rx-chip')];
    expect(chips.map((c) => c.querySelector('.rx-emoji')!.textContent)).toEqual(['👍', HEART]);
    expect(chips[0]!.querySelector('.rx-n')!.textContent).toBe('2');
    expect(chips[1]!.querySelector('.rx-n')).toBeNull();
    expect(chips[0]!.querySelectorAll('.avatar').length).toBe(2);
    expect(chips[1]!.classList.contains('mine')).toBe(true);
    expect(chips[0]!.classList.contains('mine')).toBe(false);
    expect(chips[0]!.getAttribute('aria-label')).toBe('👍 Alice, Bob. Add your reaction');
    expect(chips[1]!.getAttribute('aria-label')).toBe(`${HEART} You. Remove your reaction`);
  });
  it('my queued reaction is dimmed', () => {
    const { container } = mount(withR(rs, { emoji: HEART, pending: true }));
    expect(container.querySelector('.rx-chip.mine')!.classList.contains('pending')).toBe(true);
  });
  it('no chips without reactions', () => {
    const { container } = mount(view());
    expect(container.querySelector('.rx-row')).toBeNull();
  });
  it('click: another emoji sets it, my own removes it; a touch tap on a chip opens no menu', () => {
    const { container } = mount(withR(rs, { emoji: HEART, pending: false }));
    const chips = container.querySelectorAll<HTMLElement>('.rx-chip');
    fireEvent.pointerDown(chips[0]!, { pointerType: 'touch', button: 0 });
    fireEvent.click(chips[0]!);
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', '👍'); // switch
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(chips[1]!);
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', null); // remove
  });
  it('a refused or failing reaction says so once', async () => {
    setReaction.mockRejectedValueOnce(new Error('x'));
    const { container } = mount(withR(rs));
    fireEvent.click(container.querySelector('.rx-chip')!);
    await waitFor(() => expect(toasts.value.some((t) => t.text === 'Could not send the reaction')).toBe(true));
    toasts.value = [];
    setReaction.mockResolvedValueOnce('not-sent' as never);
    fireEvent.click(container.querySelector('.rx-chip')!);
    await waitFor(() => expect(toasts.value.length).toBe(1));
  });
});

describe('round video on a touch screen', () => {
  it('a long press on the disc opens the menu with the reaction row (not selection mode); a long press elsewhere still selects', async () => {
    vi.useFakeTimers();
    try {
      const { container } = mount(view({ kind: 'vnote' }));
      const bubble = container.querySelector<HTMLElement>('.bubble')!;
      const disc = document.createElement('div');
      disc.className = 'vn';
      bubble.appendChild(disc); // the lazy VnoteBubble is not loaded here: only the marker class matters
      fireEvent.pointerDown(disc, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole('group', { name: 'Reactions' })).not.toBeNull();
      fireEvent.pointerUp(disc, { pointerType: 'touch' });
      fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'React with 👍' }));
      expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', '👍');
      expect(selection.value).toBeNull();
      fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
      act(() => void vi.advanceTimersByTime(600));
      expect(selection.value?.items.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('desktop heart and picker', () => {
  it('the heart is in the bubble; hovering it with a mouse opens the picker, a touch pointer does not', () => {
    const { container } = mount(view());
    const heart = container.querySelector<HTMLElement>('.rx-heart')!;
    expect(heart.getAttribute('aria-label')).toBe('React');
    fireEvent.pointerEnter(heart, { pointerType: 'touch' });
    expect(picker.value).toBeNull();
    fireEvent.pointerEnter(heart, { pointerType: 'mouse' });
    expect(picker.value?.msg.clientMsgId).toBe('cm1');
    expect(container.querySelector('.msg.rx-on')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: /^React with/ }).map((b) => b.textContent)).toEqual([...REACTIONS]);
  });
  it('clicking the heart alone sets the heart, and removes my reaction when it already is the heart', () => {
    const a = mount(view());
    fireEvent.click(a.container.querySelector('.rx-heart')!);
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', HEART);
    a.unmount();
    const b = mount(withR([{ emoji: HEART, userIds: ['me'], mine: true }], { emoji: HEART, pending: false }));
    expect(b.container.querySelector('.rx-heart.mine')).not.toBeNull();
    fireEvent.click(b.container.querySelector('.rx-heart')!);
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', null);
  });
  it('picker: an emoji sets it and closes; mine removes it; Escape closes', () => {
    const { container } = mount(withR([{ emoji: '🔥', userIds: ['me'], mine: true }], { emoji: '🔥', pending: false }));
    const heart = container.querySelector<HTMLElement>('.rx-heart')!;
    act(() => openPicker(view({ reactions: [], myReaction: { emoji: '🔥', pending: false } }), heart));
    fireEvent.click(screen.getByRole('button', { name: 'React with 👍' }));
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', '👍');
    expect(picker.value).toBeNull();
    act(() => openPicker(view({ myReaction: { emoji: '🔥', pending: false } }), heart));
    expect(screen.getByRole('button', { name: 'React with 🔥' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'React with 🔥' }));
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', null);
    act(() => openPicker(view(), heart));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(picker.value).toBeNull();
  });
  it('Escape and picking return the focus to the heart; Escape stops there (other Escape listeners do not see it)', () => {
    const { container } = mount(view());
    const heart = container.querySelector<HTMLElement>('.rx-heart')!;
    const other = vi.fn();
    window.addEventListener('keydown', other);
    act(() => openPicker(view(), heart, true));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(picker.value).toBeNull();
    expect(document.activeElement).toBe(heart);
    expect(other).not.toHaveBeenCalled();
    window.removeEventListener('keydown', other);
    (document.activeElement as HTMLElement).blur();
    act(() => openPicker(view(), heart));
    fireEvent.click(screen.getByRole('button', { name: 'React with 👍' }));
    expect(document.activeElement).toBe(heart);
  });
  it('no heart in selection mode, on tombstones, on unsent messages and on calls', () => {
    act(() => startSelect(view()));
    expect(mount(view()).container.querySelector('.rx-heart')).toBeNull();
    clearSelection();
    cleanup();
    for (const m of [view({ deleted: true, body: null, kind: 'unknown' }), view({ seq: null, key: 'pending:x' }), view({ kind: 'call' })]) {
      const { container, unmount } = mount(m);
      expect(container.querySelector('.rx-heart')).toBeNull();
      unmount();
    }
  });
});

describe('reaction row in the menu', () => {
  it('shows the seven emoji above the actions, mine highlighted; choosing one sets it and closes the menu', async () => {
    const { container } = mount(view({ myReaction: { emoji: '😢', pending: false } }));
    fireEvent.contextMenu(container.querySelector('.bubble')!, { clientX: 20, clientY: 20 });
    await screen.findByRole('menu');
    const row = [...container.ownerDocument.querySelectorAll('.msg-menu-react [role="menuitemcheckbox"]')];
    expect(row.map((b) => b.textContent)).toEqual([...REACTIONS]);
    expect(row.find((b) => b.textContent === '😢')!.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(row.find((b) => b.textContent === '🔥')!);
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', '🔥');
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('choosing my own again removes it', async () => {
    const { container } = mount(view({ myReaction: { emoji: '😢', pending: false } }));
    fireEvent.contextMenu(container.querySelector('.bubble')!, { clientX: 20, clientY: 20 });
    await screen.findByRole('menu');
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'React with 😢' }));
    expect(setReaction).toHaveBeenLastCalledWith('c', 'cm1', null);
  });
});

describe('live updates in the list', () => {
  let oh: PropertyDescriptor | undefined;
  beforeEach(() => {
    oh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.dataset.k ? 60 : 0; } });
  });
  afterEach(() => {
    if (oh) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', oh);
  });
  const mountList = async () => {
    const r = render(<MessageList chat={chat} apiRef={{ current: null }} />);
    await waitFor(() => expect(r.container.querySelectorAll('.msg').length).toBe(2));
    await waitFor(() => expect(handlers.length).toBeGreaterThan(0));
    return r;
  };

  it('the reactions event updates the chips of a held message; unknown ids are ignored', async () => {
    const { container } = await mountList();
    expect(container.querySelector('.rx-chip')).toBeNull();
    findMessage.mockImplementation(async (...a: unknown[]) => (a[1] === 'cm2' ? view({ key: 'c:2', seq: 2, clientMsgId: 'cm2', reactions: [{ emoji: '🔥', userIds: ['v'], mine: false }] }) : null));
    act(() => emit('reactions', { chatId: 'c', clientMsgIds: ['cm2', 'not-held'] }));
    await waitFor(() => expect(container.querySelector('.msg[data-cmid="cm2"] .rx-chip')).not.toBeNull());
    expect(findMessage).not.toHaveBeenCalledWith('c', 'not-held');
    // removal
    findMessage.mockImplementation(async () => view({ key: 'c:2', seq: 2, clientMsgId: 'cm2' }));
    act(() => emit('reactions', { chatId: 'c', clientMsgIds: ['cm2'] }));
    await waitFor(() => expect(container.querySelector('.rx-chip')).toBeNull());
  });

  it('REACTION_FAILED toasts', async () => {
    await mountList();
    act(() => emit('error', { code: 'REACTION_FAILED', message: 'x', chatId: 'c' }));
    expect(toasts.value.some((t) => t.text === 'Could not send the reaction')).toBe(true);
  });
});
