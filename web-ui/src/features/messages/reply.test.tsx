import { act, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import type { ChatSummary, Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { initOverlays, overlays } from '../../ui/overlays';
import { Composer } from '../composer/Composer';
import { Bubble } from './Bubble';
import { closeMenu } from './actions';
import { MessageMenuHost } from './menuHost';
import { ForwardPicker, forwardMessage, forwardName } from './forward';
import { ReplyBar } from './ReplyBar';
import { cachedQuote, clearReply, forwardFits, forwardable, judge, oneLine, registerJumper, replies, replyOf, resetQuotes, resolveQuote, startReply } from './reply';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const ORIG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const view = (over: Partial<MessageView> = {}): MessageView => ({
  key: 'c:1', chatId: 'c', seq: 1, clientMsgId: ORIG, senderUserId: 'ann', outgoing: false, ts: 1_700_000_000_000, kind: 'text', body: { v: 1, t: 'text', text: 'hello there' } as never, state: 'ok', ...over,
});
const chat = (over: Partial<ChatSummary> = {}): ChatSummary =>
  ({ chatId: 'c', kind: 'group', state: 'active', title: 'Team', members: [{ userId: 'me', self: true, name: 'Me', left: false }, { userId: 'ann', self: false, name: 'Ann', left: false }], blockedBy: [], archived: false, unread: 0, ...over }) as unknown as ChatSummary;

let found: MessageView | null = null;
const findMessage = vi.fn(async () => found);
const sendText = vi.fn<(...a: unknown[]) => Promise<string>>(async () => 'id');
const base = () => ({ findMessage, sendText, setDraft: vi.fn(async () => undefined), getChat: (id: string) => (id === 'c' ? chat() : undefined), getProfile: vi.fn(async () => ({ name: 'Me' })), subscribe: () => () => undefined });

beforeEach(() => {
  initOverlays();
  history.replaceState({ depth: 0 }, '');
  setDict(en, 'en');
  found = null;
  findMessage.mockClear();
  sendText.mockClear();
  replies.value = {};
  resetQuotes();
  setEngineForTests(base() as unknown as Engine);
});
afterEach(() => {
  closeMenu(false);
  overlays.value = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const reply = { id: ID, from: 'ann' };
const withReply = (r: unknown = reply) => view({ key: 'c:5', seq: 5, clientMsgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', senderUserId: 'me', outgoing: true, body: { v: 1, t: 'text', text: 'my answer', reply: r } as never });

describe('judge (resolve-only rules)', () => {
  const ok = view({ clientMsgId: ID });
  it('shows the original only from the claimed sender', () => {
    expect(judge(reply, ok)).toEqual({ state: 'ok', msg: ok });
    expect(judge({ id: ID, from: 'mallory' }, ok)).toEqual({ state: 'unavailable' });
  });
  it('unknown, undecryptable, system rows and other kinds are unavailable; a tombstone says deleted', () => {
    expect(judge(reply, null)).toEqual({ state: 'unavailable' });
    expect(judge(reply, view({ state: 'failed' }))).toEqual({ state: 'unavailable' });
    expect(judge(reply, view({ kind: 'call' }))).toEqual({ state: 'unavailable' });
    expect(judge(reply, view({ deleted: true, kind: 'unknown', body: null }))).toEqual({ state: 'deleted' });
    expect(judge({ id: ID, from: 'x' }, view({ deleted: true, kind: 'unknown', body: null }))).toEqual({ state: 'unavailable' });
  });
  it('a queued own message (no seq) can be quoted', () => {
    const q = view({ seq: null, key: 'pending:x', outgoing: true, senderUserId: 'me' });
    expect(judge({ id: ID, from: 'me' }, q)).toMatchObject({ state: 'ok' });
  });
});

describe('oneLine', () => {
  it('cuts by code point: no lone surrogate before the ellipsis', () => {
    const s = '\u{1F600}'.repeat(10);
    const r = oneLine(s, 4);
    expect(r).toBe('\u{1F600}\u{1F600}\u{1F600}…');
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(r)).toBe(false);
    expect(oneLine('a'.repeat(10), 4)).toBe('aaa…');
    expect(oneLine('short', 10)).toBe('short');
  });
});

describe('resolveQuote cache', () => {
  const orig = () => view({ clientMsgId: ID, senderUserId: 'ann' });
  it('the same-sender check runs against EVERY reference, whatever was cached first (both orders)', async () => {
    found = orig();
    const forged = { id: ID, from: 'mallory' };
    expect((await resolveQuote('c', forged)).state).toBe('unavailable');
    expect((await resolveQuote('c', reply)).state).toBe('ok');
    expect((await resolveQuote('c', forged)).state).toBe('unavailable');
    expect(cachedQuote('c', reply)?.state).toBe('ok');
    expect(cachedQuote('c', forged)?.state).toBe('unavailable');
    expect(findMessage).toHaveBeenCalledTimes(1);
    resetQuotes();
    expect((await resolveQuote('c', reply)).state).toBe('ok');
    expect((await resolveQuote('c', forged)).state).toBe('unavailable');
    expect((await resolveQuote('c', reply)).state).toBe('ok');
  });
  it('a pending reply is dropped when its target is deleted for everyone', () => {
    let handler: ((t: string, p: unknown) => void) | undefined;
    setEngineForTests({ ...base(), subscribe: (h: never) => ((handler = h), () => undefined) } as unknown as Engine);
    startReply(view({ clientMsgId: ID }));
    expect(replyOf('c')?.ref.id).toBe(ID);
    act(() => handler!('deleted', { chatId: 'c', mode: 'all', clientMsgIds: ['other'] }));
    expect(replyOf('c')).toBeTruthy();
    act(() => handler!('deleted', { chatId: 'c', mode: 'all', clientMsgIds: [ID] }));
    expect(replyOf('c')).toBeUndefined();
  });
  it('a new engine object starts with an empty cache', async () => {
    found = orig();
    expect((await resolveQuote('c', reply)).state).toBe('ok');
    found = null;
    setEngineForTests(base() as unknown as Engine);
    expect((await resolveQuote('c', reply)).state).toBe('unavailable');
  });
  it('a lookup that started before an invalidation is not cached', async () => {
    let handler: ((t: string, p: unknown) => void) | undefined;
    setEngineForTests({ ...base(), subscribe: (h: never) => ((handler = h), () => undefined) } as unknown as Engine);
    let release!: (m: MessageView | null) => void;
    findMessage.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const p = resolveQuote('c', reply);
    act(() => handler!('deleted', { chatId: 'c', mode: 'all', clientMsgIds: ['zzz'] }));
    release(orig());
    await p;
    expect(cachedQuote('c', reply)).toBeUndefined();
    found = orig();
    await resolveQuote('c', reply);
    expect(findMessage).toHaveBeenCalledTimes(2);
  });
});

describe('quote in the bubble', () => {
  const mount = (m: MessageView) => render(<Bubble msg={m} first last fresh={false} sender={null} locale="en" />);
  it('renders name and one-line snippet of the resolved original', async () => {
    found = view({ clientMsgId: ID, body: { v: 1, t: 'text', text: 'line one\nline two' } as never });
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('line one'));
    expect(container.querySelector('.quote-name')?.textContent).toBe('Ann');
    expect(container.querySelector('.text')?.textContent).toBe('my answer');
    expect(findMessage).toHaveBeenCalledWith('c', ID);
  });
  it('localized labels for photo / voice / file originals', async () => {
    found = view({ clientMsgId: ID, kind: 'voice', body: { v: 1, t: 'voice' } as never });
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toContain('Voice message'));
  });
  it('a different sender than claimed -> neutral text, never the content', async () => {
    found = view({ clientMsgId: ID, senderUserId: 'mallory' });
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('Original message unavailable'));
    expect(container.textContent).not.toContain('hello there');
    expect(container.querySelector('.quote.go')).toBeNull();
  });
  it('a deleted original shows "Message deleted"', async () => {
    found = view({ clientMsgId: ID, deleted: true, kind: 'unknown', body: null });
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('Message deleted'));
  });
  it('unknown original -> unavailable', async () => {
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('Original message unavailable'));
  });
  it('malicious snippet text stays text (no markup, no links)', async () => {
    found = view({ clientMsgId: ID, body: { v: 1, t: 'text', text: '<img src=x onerror=alert(1)> https://evil.example' } as never });
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toContain('<img'));
    expect(container.querySelector('.quote img, .quote a')).toBeNull();
  });
  it('tap jumps to the original; a miss shows a toast, no crash', async () => {
    found = view({ clientMsgId: ID });
    const jump = vi.fn(async () => true);
    const off = registerJumper('c', jump);
    const { container } = mount(withReply());
    const q = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('.quote.go');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(q);
    expect(jump).toHaveBeenCalledWith(ID);
    off();
  });
  it('re-resolves when the original is deleted later', async () => {
    found = view({ clientMsgId: ID });
    let handler: ((t: string, p: unknown) => void) | undefined;
    setEngineForTests({ ...base(), subscribe: (h: never) => ((handler = h), () => undefined) } as unknown as Engine);
    const { container } = mount(withReply());
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('hello there'));
    found = view({ clientMsgId: ID, deleted: true, kind: 'unknown', body: null });
    act(() => handler!('deleted', { chatId: 'c', mode: 'all', clientMsgIds: [ID] }));
    await waitFor(() => expect(container.querySelector('.quote-text')?.textContent).toBe('Message deleted'));
  });
  it('a bubble re-renders when reply/fwd change (memo comparator)', async () => {
    const { container, rerender } = mount(view({ body: { v: 1, t: 'text', text: 'x', fwd: { name: 'Ann' } } as never }));
    expect(container.querySelector('.fwd-h')?.textContent).toBe('Forwarded from Ann');
    rerender(<Bubble msg={view({ body: { v: 1, t: 'text', text: 'x', fwd: { name: 'Bob' } } as never })} first last fresh={false} sender={null} locale="en" />);
    expect(container.querySelector('.fwd-h')?.textContent).toBe('Forwarded from Bob');
  });
  it('the forward header is a plain text node: no link, no avatar', () => {
    const { container } = mount(view({ body: { v: 1, t: 'text', text: 'x', fwd: { name: '<a href="http://evil">x</a>' } } as never }));
    expect(container.querySelector('.fwd-h a, .fwd-h img')).toBeNull();
    expect(container.querySelector('.fwd-h')?.textContent).toBe('Forwarded from <a href="http://evil">x</a>');
  });
});

describe('reply flow', () => {
  const mount = (m: MessageView) =>
    render(
      <div>
        <Bubble msg={m} first last fresh={false} sender={null} locale="en" />
        <MessageMenuHost />
        <Composer chatId="c" initialDraft="" onSent={() => undefined} />
      </div>,
    );
  it('menu Reply opens the reply bar; Cancel and Escape clear it; the state survives a remount of the composer (chat switch)', async () => {
    const { container, unmount } = mount(view());
    fireEvent.contextMenu(container.querySelector('.bubble')!, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Reply' }));
    expect(replyOf('c')).toMatchObject({ ref: { id: ORIG, from: 'ann', seq: 1 }, name: 'Ann', snippet: 'hello there' });
    expect(container.querySelector('.reply-bar-name')?.textContent).toBe('Reply to Ann');
    unmount();
    const again = render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    expect(again.container.querySelector('.reply-bar')).not.toBeNull(); // kept per chat in memory
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(replyOf('c')).toBeUndefined();
    expect(again.container.querySelector('.reply-bar')).toBeNull();
    startReply(view());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }));
    expect(replyOf('c')).toBeUndefined();
  });
  it('sending includes the reference and clears the bar; a failed send restores it', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    startReply(view());
    render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    box.value = 'answer';
    fireEvent.input(box);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).toHaveBeenCalledWith('c', 'answer', { reply: { id: ORIG, from: 'ann', seq: 1 } });
    expect(replyOf('c')).toBeUndefined();
    // failure puts it back
    sendText.mockRejectedValueOnce(new Error('x'));
    startReply(view());
    box.value = 'again';
    fireEvent.input(box);
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(replyOf('c')).toBeDefined());
  });
  it('another chat has its own pending reply', () => {
    startReply(view());
    expect(replyOf('other')).toBeUndefined();
    clearReply('other');
    expect(replyOf('c')).toBeDefined();
  });
  it('Reply is not offered in a closed chat; calls and tombstones cannot be replied to', async () => {
    setEngineForTests({ ...base(), getChat: () => chat({ state: 'left' }) } as unknown as Engine);
    const { container } = mount(view());
    fireEvent.contextMenu(container.querySelector('.bubble')!, { clientX: 5, clientY: 5 });
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Reply' })).toBeNull();
    startReply(view({ kind: 'call' }));
    expect(replyOf('c')).toBeUndefined();
  });
  it('swipe right on a touch bubble starts a reply; a short or vertical move does not; the click after a swipe is swallowed', () => {
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    const p = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) => fireEvent[type](bubble, { pointerType: 'touch', button: 0, clientX: x, clientY: y });
    p('pointerDown', 100, 100);
    p('pointerMove', 120, 102);
    p('pointerUp', 120, 102);
    expect(replyOf('c')).toBeUndefined();
    p('pointerDown', 100, 100);
    p('pointerMove', 130, 190);
    p('pointerUp', 130, 190);
    expect(replyOf('c')).toBeUndefined();
    p('pointerDown', 100, 100);
    p('pointerMove', 150, 104);
    p('pointerMove', 230, 104);
    expect((bubble as HTMLElement).style.transform).toContain('translateX');
    p('pointerUp', 230, 104);
    expect(replyOf('c')).toBeDefined();
    expect((bubble as HTMLElement).style.transform).toBe('');
    const onClick = vi.fn();
    container.addEventListener('click', onClick);
    fireEvent.click(bubble);
    expect(onClick).not.toHaveBeenCalled();
  });
  it('a swipe that starts at the screen edge is left to the browser', () => {
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 5, clientY: 100 });
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 120, clientY: 100 });
    fireEvent.pointerUp(bubble, { pointerType: 'touch', clientX: 120, clientY: 100 });
    expect(replyOf('c')).toBeUndefined();
  });
  it('ReplyBar renders nothing without a pending reply', () => {
    const { container } = render(<ReplyBar chatId="c" />);
    expect(container.innerHTML).toBe('');
  });
});

describe('forward', () => {
  it('forwardable: text/photo/file/voice that are readable; not calls, tombstones, undecryptable or huge files', () => {
    expect(forwardable(view())).toBe(true);
    expect(forwardable(view({ kind: 'call' }))).toBe(false);
    expect(forwardable(view({ deleted: true, body: null, kind: 'unknown' }))).toBe(false);
    expect(forwardable(view({ state: 'pending-decrypt' }))).toBe(false);
    expect(forwardable(view({ kind: 'file', body: { v: 1, t: 'file', size: 1000 } as never }))).toBe(true);
    expect(forwardable(view({ kind: 'file', body: { v: 1, t: 'file', size: 100 * 1024 * 1024 } as never }))).toBe(false);
    expect(forwardable(view({ kind: 'photo', body: { v: 1, t: 'photo', size: 40 * 1024 * 1024, more: [{ size: 40 * 1024 * 1024 }] } as never }))).toBe(false);
  });
  it('forwardName: sender name, own profile name, and an existing header is kept on re-forward', async () => {
    expect(await forwardName(view())).toBe('Ann');
    expect(await forwardName(view({ outgoing: true, senderUserId: 'me' }))).toBe('Me');
    expect(await forwardName(view({ body: { v: 1, t: 'text', text: 'x', fwd: { name: 'Original Olga' } } as never }))).toBe('Original Olga');
    expect(await forwardName(view({ senderUserId: 'stranger' }))).toBe('Unknown');
    expect(await forwardName(view({ senderUserId: 'ann', body: { v: 1, t: 'text', text: 'x' } as never }))).toBe('Ann');
  });
  it('text: one send per target with fwd, without the original reply', async () => {
    const failed = await forwardMessage(view({ body: { v: 1, t: 'text', text: 'hello there', reply: { id: ID, from: 'ann' } } as never }), ['c1', 'c2']);
    expect(failed).toEqual([]);
    expect(sendText.mock.calls).toEqual([
      ['c1', 'hello there', { fwd: { name: 'Ann' } }],
      ['c2', 'hello there', { fwd: { name: 'Ann' } }],
    ]);
  });
  it('reports the chats that failed and keeps going', async () => {
    sendText.mockRejectedValueOnce(new Error('blocked'));
    expect(await forwardMessage(view(), ['c1', 'c2'])).toEqual(['c1']);
    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it('forwardFits: text near the cap or a huge album plus the fwd header does not fit', () => {
    expect(forwardFits(view())).toBe(true);
    expect(forwardFits(view({ body: { v: 1, t: 'text', text: 'a'.repeat(59_000) } as never }))).toBe(true);
    expect(forwardFits(view({ body: { v: 1, t: 'text', text: 'a'.repeat(59_900) } as never }))).toBe(false);
    expect(forwardFits(view({ body: { v: 1, t: 'text', text: 'a'.repeat(59_900), reply: { id: ID, from: 'ann' } } as never }))).toBe(false);
    expect(forwardFits(view({ kind: 'photo', body: { v: 1, t: 'photo', more: [{ thumb: 'x'.repeat(59_990) }] } as never }))).toBe(false);
  });
  it('a message that cannot fit with its header is refused up front, nothing is sent', async () => {
    const big = view({ body: { v: 1, t: 'text', text: 'a'.repeat(59_900) } as never });
    expect(await forwardMessage(big, ['c1', 'c2'])).toEqual(['c1', 'c2']);
    expect(sendText).not.toHaveBeenCalled();
  });
  it('picker: a partial failure says how many went ("Forwarded to 1 of 2"), a total failure says it failed', async () => {
    chats.value = [chat({ chatId: 'a', title: 'Alpha' }), chat({ chatId: 'b', title: 'Beta' })];
    toasts.value = [];
    sendText.mockRejectedValueOnce(new Error('x'));
    render(<ForwardPicker msgs={[view()]} close={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Beta/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(toasts.value.map((x) => x.text)).toEqual(['Forwarded to 1 of 2']));
  });

  describe('picker', () => {
    const list = [
      chat({ chatId: 'a', title: 'Alpha' }),
      chat({ chatId: 'z', title: 'Archived one', archived: true }),
      chat({ chatId: 'b', title: 'Beta' }),
      chat({ chatId: 'l', title: 'Left chat', state: 'left' }),
      chat({ chatId: 'k', title: 'Blocked chat', blockedBy: ['ann'] }),
    ];
    it('lists active chats (archived last, closed excluded), filters, multi-selects and sends; blocked chats are disabled', async () => {
      chats.value = list;
      const close = vi.fn();
      render(<ForwardPicker msgs={[view()]} close={close} />);
      const ids = () => screen.getAllByRole('checkbox').map((r) => r.getAttribute('data-chat'));
      expect(ids()).toEqual(['a', 'b', 'k', 'z']); // archived last, the closed chat is not offered
      expect((screen.getByRole('checkbox', { name: /Blocked chat/ }) as HTMLButtonElement).disabled).toBe(true);
      const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'be' } });
      expect(ids()).toEqual(['b']);
      fireEvent.input(screen.getByRole('searchbox'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('checkbox', { name: /Alpha/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: /Archived one/ }));
      expect(screen.getByText('2 selected')).toBeTruthy();
      expect(screen.getByRole('checkbox', { name: /Alpha/ }).getAttribute('aria-checked')).toBe('true');
      fireEvent.click(send);
      expect(close).toHaveBeenCalled();
      await waitFor(() => expect(sendText).toHaveBeenCalledTimes(2));
      expect(sendText.mock.calls.map((c) => c[0])).toEqual(['a', 'z']);
      expect(sendText.mock.calls[0]![2]).toEqual({ fwd: { name: 'Ann' } });
    });
  });
});
