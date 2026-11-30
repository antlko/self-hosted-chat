import { act, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { Bubble } from './Bubble';
import { MessageMenuHost, closeMenu, menu } from './actions';

const MID = '11111111-1111-4111-8111-111111111111';
const view = (over: Partial<MessageView> = {}): MessageView => ({
  key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', senderUserId: 'u', outgoing: false, ts: 1_700_000_000_000, kind: 'text', body: { v: 1, t: 'text', text: 'hello there' } as never, state: 'ok', ...over,
});

const forEveryone = vi.fn(async () => [{ clientMsgId: 'x', outcome: 'deleted' as const }]);
const forMe = vi.fn(async () => [{ clientMsgId: 'x', outcome: 'deleted' as const }]);
let chatState = 'active';

function mount(m: MessageView) {
  return render(
    <div>
      <Bubble msg={m} first last fresh={false} sender={null} locale="en" />
      <MessageMenuHost />
      <OverlayHost />
    </div>,
  );
}
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));

beforeEach(() => {
  initOverlays();
  history.replaceState({ depth: 0 }, ''); // an overlay left open by a previous test must not leave a stale history entry that the next close walks back into
  setDict(en, 'en');
  chatState = 'active';
  forEveryone.mockClear();
  forMe.mockClear();
  setEngineForTests({ getChat: () => ({ state: chatState }), deleteMessagesForEveryone: forEveryone, deleteMessagesForMe: forMe } as unknown as Engine);
});
afterEach(() => {
  closeMenu(false);
  overlays.value = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('message actions menu', () => {
  it('opens on right-click, with Reply / Forward / Delete, first focused; Escape closes and returns focus to the "..." button', async () => {
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    fireEvent.contextMenu(bubble, { clientX: 40, clientY: 40 });
    const menuEl = await screen.findByRole('menu');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Reply', 'Forward', 'Delete']);
    expect(document.activeElement).toBe(items[0]);
    expect(menuEl.getAttribute('aria-label')).toBe('Message actions');
    fireEvent.keyDown(menuEl, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.msg-more'));
  });

  it('has a visible "..." button that works without long-press or right-click', async () => {
    const { container } = mount(view({ outgoing: true }));
    const btn = container.querySelector<HTMLButtonElement>('.msg-more')!;
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-label')).toBe('Message actions');
    fireEvent.click(btn);
    await screen.findByRole('menu');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.msg.selected')).not.toBeNull();
    fireEvent.click(btn); // toggles
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens on a long touch press, not on a short tap or when the finger moves', async () => {
    vi.useFakeTimers();
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.pointerUp(bubble, { pointerType: 'touch' });
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 10, clientY: 60 });
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByRole('menu')).toBeTruthy();
    // the click that ends a long press must not reach what is under the finger
    const onClick = vi.fn();
    container.addEventListener('click', onClick);
    fireEvent.click(bubble);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('offers nothing for calls, undecryptable, unsent messages and tombstones', () => {
    for (const m of [view({ kind: 'call' }), view({ state: 'failed' }), view({ seq: null, key: 'pending:x', outgoing: true }), view({ deleted: true, body: null, kind: 'unknown' })]) {
      const { container, unmount } = mount(m);
      expect(container.querySelector('.msg-more')).toBeNull();
      fireEvent.contextMenu(container.querySelector('.bubble')!);
      expect(menu.value).toBeNull();
      unmount();
    }
  });
});

describe('delete confirmation', () => {
  const open = async (m: MessageView) => {
    const r = mount(m);
    fireEvent.contextMenu(r.container.querySelector('.bubble')!, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByRole('dialog');
    return r;
  };

  it('own message: delete for everyone / only for me / Cancel, Cancel focused', async () => {
    await open(view({ outgoing: true }));
    const dlg = screen.getByRole('dialog');
    expect(dlg.getAttribute('aria-label')).toBe('Delete this message?');
    const labels = [...dlg.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Delete for everyone', 'Delete only for me', 'Cancel']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('received message: only "Delete for me" and Cancel', async () => {
    await open(view());
    const labels = [...screen.getByRole('dialog').querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Delete for me', 'Cancel']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
  });

  it('own message in a chat I left: no "for everyone"', async () => {
    chatState = 'left';
    await open(view({ outgoing: true }));
    expect([...screen.getByRole('dialog').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Delete for me', 'Cancel']);
  });

  it('Cancel closes without calling the engine and returns focus to the "..." button', async () => {
    const { container } = await open(view({ outgoing: true }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(overlays.value).toHaveLength(0)); // history.back() is async in jsdom
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('.msg-more')));
    expect(forEveryone).not.toHaveBeenCalled();
    expect(forMe).not.toHaveBeenCalled();
  });

  it('"Delete for everyone" calls the engine once and asks the server to drop the media (best effort)', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const photo = { v: 1, t: 'photo', mediaId: MID, key: 'k', noncePrefix: 'n', ctSha256: 'c', mime: 'image/jpeg', size: 1, w: 1, h: 1, more: [{ mediaId: '22222222-2222-4222-8222-222222222222' }] };
    await open(view({ outgoing: true, kind: 'photo', body: photo as never }));
    fireEvent.click(screen.getByText('Delete for everyone'));
    await waitFor(() => expect(forEveryone).toHaveBeenCalledWith('c', ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledWith(`/api/media/${MID}`, expect.objectContaining({ method: 'DELETE' }));
    expect(forMe).not.toHaveBeenCalled();
  });

  it('a failing media delete does not fail the operation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await open(view({ outgoing: true, kind: 'voice', body: { v: 1, t: 'voice', mediaId: MID } as never }));
    fireEvent.click(screen.getByText('Delete for everyone'));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
  });

  it('"Delete only for me" never sends anything to everyone', async () => {
    await open(view({ outgoing: true }));
    fireEvent.click(screen.getByText('Delete only for me'));
    await waitFor(() => expect(forMe).toHaveBeenCalledTimes(1));
    expect(forEveryone).not.toHaveBeenCalled();
    await flush();
  });

  it('an engine refusal keeps the dialog open (nothing is lost silently)', async () => {
    forEveryone.mockResolvedValueOnce([{ clientMsgId: 'x', outcome: 'not-sent' as never }]);
    await open(view({ outgoing: true }));
    fireEvent.click(screen.getByText('Delete for everyone'));
    await flush();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByText('Cancel') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('tombstone bubble', () => {
  const tomb = view({ deleted: true, body: null, kind: 'unknown', outgoing: true });
  it('is muted, has the time, no ticks and no actions; localized', () => {
    for (const [d, l, text] of [[en, 'en', 'Message deleted'], [ru, 'ru', 'Сообщение удалено'], [uk, 'uk', 'Повідомлення видалено']] as const) {
      setDict(d, l);
      const { container, unmount } = mount(tomb);
      expect(container.querySelector('.msg.tomb .muted-text')!.textContent).toBe(text);
      expect(container.querySelector('time')).not.toBeNull();
      expect(container.querySelector('.tick, svg')).toBeNull();
      expect(container.querySelector('.msg-more, [role="button"]')).toBeNull();
      expect(container.textContent).not.toContain('hello');
      unmount();
    }
    setDict(en, 'en');
  });
});

describe('action strings exist in every language', () => {
  it('en/ru/uk define every key used by the dialog and menu', () => {
    for (const k of ['msg.deleted', 'msg.actions', 'msg.delete', 'msg.del.title', 'msg.del.everyone', 'msg.del.onlyMe', 'msg.del.me', 'msg.del.fail']) {
      for (const d of [en, ru, uk] as Record<string, string>[]) expect(d[k]).toBeTruthy();
    }
  });
});
