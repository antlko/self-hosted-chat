import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import type { ChatSummary, Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { MessageList } from './MessageList';
import { SelectionBar } from './SelectionBar';
import { forwardMessages } from './forward';
import { SELECT_MAX, clearSelection, isPicked, pickedList, pruneSelection, selection, startSelect, toggleSelect } from './selection';

const msg = (seq: number, over: Partial<MessageView> = {}): MessageView =>
  ({ key: `c:${seq}`, chatId: 'c', seq, clientMsgId: `id${seq}`, senderUserId: 'u1', outgoing: false, ts: 1_700_000_000_000 + seq, kind: 'text', body: { v: 1, t: 'text', text: `m${seq}` }, state: 'ok', ...over }) as unknown as MessageView;
const chat = { chatId: 'c', kind: 'direct', state: 'active', title: 'T', members: [], blockedBy: [], unread: 0 } as unknown as ChatSummary;

const forEveryone = vi.fn(async (_c: string, ids: string[]) => ids.map((clientMsgId) => ({ clientMsgId, outcome: 'deleted' as const })));
const forMe = vi.fn(async (_c: string, ids: string[]) => ids.map((clientMsgId) => ({ clientMsgId, outcome: 'deleted' as const })));
const sendText = vi.fn(async () => undefined);
let list: MessageView[] = [];

let oh: PropertyDescriptor | undefined;
const clock = 1e6;
beforeEach(() => {
  // jsdom has no layout: give the virtual list rows a height so that it renders them all
  oh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.dataset.k ? 60 : 0; } });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  initOverlays();
  history.replaceState({ depth: 0 }, '');
  setDict(en, 'en');
  forEveryone.mockClear();
  forMe.mockClear();
  sendText.mockClear();
  toasts.value = [];
  list = [msg(1), msg(2), msg(3)];
  setEngineForTests({
    loadLatest: async () => ({ messages: list, hasMore: false }),
    loadBefore: async () => ({ messages: [], hasMore: false }),
    subscribe: () => () => undefined,
    reportViewed: vi.fn(),
    getChat: () => chat,
    getProfile: async () => ({ name: 'Me' }),
    deleteMessagesForEveryone: forEveryone,
    deleteMessagesForMe: forMe,
    sendText,
  } as unknown as Engine);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (oh) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', oh);
  cleanup();
  clearSelection();
  overlays.value = [];
});

describe('selection state', () => {
  it('starts with one message, toggles, keeps ascending order and stops at the engine limit with a toast', () => {
    startSelect(msg(5));
    toggleSelect(msg(2));
    expect(pickedList().map((m) => m.seq)).toEqual([2, 5]);
    toggleSelect(msg(2));
    expect(isPicked('id2')).toBe(false);
    for (let i = 10; i < 10 + SELECT_MAX + 5; i++) toggleSelect(msg(i));
    expect(selection.value!.items.size).toBe(SELECT_MAX);
    expect(toasts.value.some((x) => x.text.includes(String(SELECT_MAX)))).toBe(true);
  });
  it('shift range selects everything between the last toggled message and the clicked one', () => {
    const all = [1, 2, 3, 4, 5].map((n) => msg(n));
    startSelect(all[0]!);
    toggleSelect(all[3]!, { range: true, ordered: all });
    expect(pickedList().map((m) => m.seq)).toEqual([1, 2, 3, 4]);
  });
  it('messages that disappear leave the selection; the mode ends when none is left', () => {
    startSelect(msg(1));
    toggleSelect(msg(2));
    pruneSelection('c', [msg(2), msg(3)]);
    expect(pickedList().map((m) => m.seq)).toEqual([2]);
    pruneSelection('c', [msg(2, { deleted: true })]);
    expect(selection.value).toBeNull();
  });
});

describe('selection mode in the list', () => {
  const mountList = async () => {
    const r = render(
      <div>
        <MessageList chat={chat} apiRef={{ current: null }} />
      </div>,
    );
    await waitFor(() => expect(r.container.querySelectorAll('.msg').length).toBe(3));
    return r;
  };
  const row = (c: Element, n: number) => c.querySelector<HTMLElement>(`.msg[data-cmid="id${n}"]`)!.closest<HTMLElement>('.vl-row')!;

  it('shows a check on every row, a click anywhere on a row toggles it, and nothing else happens (links stay shut)', async () => {
    list = [msg(1, { body: { v: 1, t: 'text', text: 'see https://example.com' } as never }), msg(2), msg(3)];
    const { container } = await mountList();
    expect(container.querySelector('.sel-check')).toBeNull();
    act(() => startSelect(list[1]!));
    await waitFor(() => expect(container.querySelectorAll('.sel-check').length).toBe(3));
    expect(container.querySelector('.msglist')!.classList.contains('selecting')).toBe(true);
    expect(container.querySelector('.msg[data-cmid="id2"]')!.classList.contains('picked')).toBe(true);
    const link = container.querySelector('a')!;
    expect(fireEvent.click(link)).toBe(false); // default prevented: the link did not open
    await waitFor(() => expect(isPicked('id1')).toBe(true));
    fireEvent.click(row(container, 3)); // the row itself, outside the bubble
    await waitFor(() => expect(isPicked('id3')).toBe(true));
    fireEvent.click(row(container, 3).querySelector<HTMLElement>('.sel-check')!);
    await waitFor(() => expect(isPicked('id3')).toBe(false));
    expect(container.querySelector('.msg[data-cmid="id3"] .sel-check')!.getAttribute('aria-checked')).toBe('false');
    // no menu, no per-bubble gestures while selecting
    fireEvent.contextMenu(container.querySelector<HTMLElement>('.msg[data-cmid="id3"] .bubble')!);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the click that ends the long press which started the mode does not toggle the message off again', async () => {
    const { container } = await mountList();
    act(() => startSelect(list[0]!, true));
    await waitFor(() => expect(container.querySelector('.sel-check')).not.toBeNull());
    fireEvent.click(container.querySelector('.msg[data-cmid="id1"] .bubble')!);
    expect(isPicked('id1')).toBe(true);
  });

  it('Escape leaves the mode', async () => {
    const { container } = await mountList();
    act(() => startSelect(list[0]!));
    await waitFor(() => expect(container.querySelector('.sel-check')).not.toBeNull());
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(selection.value).toBeNull());
    await waitFor(() => expect(container.querySelector('.sel-check')).toBeNull());
  });

  it('unmounting the chat (switch) clears the selection', async () => {
    const r = await mountList();
    act(() => startSelect(list[0]!));
    await act(async () => r.unmount());
    expect(selection.value).toBeNull();
  });
});

describe('selection bar: batch delete and forward', () => {
  const mountBar = () =>
    render(
      <div>
        <SelectionBar chatId="c" />
        <OverlayHost />
      </div>,
    );
  const labels = () => [...screen.getByRole('dialog').querySelectorAll('button')].map((b) => b.querySelector('.dlg-act-label')?.textContent ?? b.textContent);

  it('shows Forward N / Delete N / Cancel; both are disabled at N = 0; Cancel leaves the mode', async () => {
    startSelect(msg(1));
    mountBar();
    expect(screen.getByRole('button', { name: 'Forward 1' })).toBeTruthy();
    toggleSelect(msg(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete 2' })).toBeTruthy());
    toggleSelect(msg(1));
    toggleSelect(msg(2));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Delete 0' }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole('button', { name: 'Forward 0' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(selection.value).toBeNull();
  });

  it('all own: one dialog with "for everyone", the engine gets every id in one call, the mode ends', async () => {
    startSelect(msg(1, { outgoing: true }));
    toggleSelect(msg(2, { outgoing: true }));
    mountBar();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2' }));
    await screen.findByRole('dialog');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Delete 2 messages?');
    expect(labels()).toEqual(['Delete for everyone', 'Delete only for me', 'Cancel']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
    fireEvent.click(screen.getByText('Delete for everyone'));
    await waitFor(() => expect(forEveryone).toHaveBeenCalledWith('c', ['id1', 'id2']));
    await waitFor(() => expect(selection.value).toBeNull());
  });

  it('mixed own and received: only "Delete for me"', async () => {
    startSelect(msg(1, { outgoing: true }));
    toggleSelect(msg(2));
    mountBar();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2' }));
    await screen.findByRole('dialog');
    expect(labels()).toEqual(['Delete for me', 'Cancel']);
    fireEvent.click(screen.getByText('Delete for me'));
    await waitFor(() => expect(forMe).toHaveBeenCalledWith('c', ['id1', 'id2']));
    expect(forEveryone).not.toHaveBeenCalled();
  });

  it('a refused delete keeps the dialog and the selection', async () => {
    forMe.mockResolvedValueOnce([{ clientMsgId: 'id1', outcome: 'not-sent' as never }]);
    startSelect(msg(1));
    toggleSelect(msg(2));
    mountBar();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByText('Delete for me'));
    await waitFor(() => expect(toasts.value.some((x) => x.text.includes('Could not delete'))).toBe(true));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(selection.value?.items.size).toBe(2);
  });

  it('Forward with a message that cannot be forwarded says so instead of dropping it silently', async () => {
    startSelect(msg(1));
    toggleSelect(msg(2, { state: 'ok', body: null as never }));
    mountBar();
    fireEvent.click(await screen.findByRole('button', { name: 'Forward 2' }));
    expect(toasts.value.some((x) => x.text.includes('cannot be forwarded'))).toBe(true);
    expect(overlays.value).toHaveLength(0);
    expect(selection.value?.items.size).toBe(2);
  });

  it('a failed copy stops that chat: later messages are not sent there (no gap), the other chat gets everything', async () => {
    sendText.mockImplementation(async (...a: unknown[]) => {
      if (a[0] === 'b' && a[1] === 'm2') throw new Error('offline');
    });
    const failed = await forwardMessages([msg(1), msg(2), msg(3)], ['a', 'b']);
    expect(failed).toEqual(['b']);
    const sent = sendText.mock.calls.map((c) => `${(c as unknown[])[0]}:${(c as unknown[])[1]}`);
    expect(sent).toEqual(['a:m1', 'b:m1', 'a:m2', 'b:m2', 'a:m3']); // nothing to b after m2 failed
    sendText.mockImplementation(async () => undefined);
  });

  it('forwards N messages in ascending order to every target', async () => {
    const failed = await forwardMessages([msg(1), msg(2), msg(3)], ['a', 'b']);
    expect(failed).toEqual([]);
    expect(sendText.mock.calls.map((c) => [(c as unknown[])[0], (c as unknown[])[1]])).toEqual([['a', 'm1'], ['b', 'm1'], ['a', 'm2'], ['b', 'm2'], ['a', 'm3'], ['b', 'm3']]);
  });
});
