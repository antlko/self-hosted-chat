import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { Bubble } from './Bubble';
import { closeMenu, menu } from './actions';
import { MessageMenuHost } from './menuHost';
import { clearSelection, selection } from './selection';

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
  localStorage.clear();
  closeMenu(false);
  clearSelection();
  overlays.value = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('message actions menu', () => {
  it('opens on right-click, with Reply / Copy / Forward / Select / Delete, first focused; Escape closes and returns focus to the bubble', async () => {
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    fireEvent.contextMenu(bubble, { clientX: 40, clientY: 40 });
    const menuEl = await screen.findByRole('menu');
    const items = within(menuEl).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Reply', 'Copy', 'Forward', 'Select', 'Delete']);
    expect(document.activeElement).toBe(items[0]);
    expect(menuEl.getAttribute('aria-label')).toBe('Message actions');
    fireEvent.keyDown(menuEl, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.bubble'));
  });

  it('has no "..." button any more; a single tap (touch) opens the menu, a mouse click does not, and the bubble is keyboard reachable', async () => {
    const { container } = mount(view({ outgoing: true }));
    expect(container.querySelector('.msg-more')).toBeNull();
    const bubble = container.querySelector<HTMLElement>('.bubble')!;
    expect(bubble.tabIndex).toBe(0);
    expect(bubble.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.pointerDown(bubble, { pointerType: 'mouse', button: 0 });
    fireEvent.click(bubble);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 30, clientY: 30 });
    fireEvent.pointerUp(bubble, { pointerType: 'touch' });
    fireEvent.click(bubble, { clientX: 30, clientY: 30 });
    await screen.findByRole('menu');
    expect(container.querySelector('.msg.selected')).not.toBeNull();
    // a touch open must not steal focus (it would close the on-screen keyboard)
    expect(menu.value).not.toBeNull();
    expect(screen.getByRole('menu').contains(document.activeElement)).toBe(false);
  });

  it('a tap opens the menu NEXT to the bubble (below it, above when there is no room), on the bubble side; it never covers the bubble', async () => {
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 800);
    const rectOf = (top: number, bottom: number) => ({ left: 100, right: 400, top, bottom, width: 300, height: bottom - top, x: 100, y: top, toJSON: () => ({}) }) as DOMRect;
    const tapAt = async (rect: DOMRect, out: boolean) => {
      const { container, unmount } = mount(view({ outgoing: out }));
      const bubble = container.querySelector<HTMLElement>('.bubble')!;
      bubble.getBoundingClientRect = () => rect;
      fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 150, clientY: (rect.top + rect.bottom) / 2 });
      fireEvent.pointerUp(bubble, { pointerType: 'touch' });
      fireEvent.click(bubble, { clientX: 150, clientY: (rect.top + rect.bottom) / 2 });
      const el = (await screen.findByRole('menu')).closest<HTMLElement>('.msg-menu')!;
      const box = { left: parseFloat(el.style.left), top: parseFloat(el.style.top) };
      unmount();
      closeMenu(false);
      return box;
    };
    const H = 5 * 48 + 12 + 50; // reply, copy, forward, select, delete + the reaction row
    const below = await tapAt(rectOf(200, 260), false);
    expect(below.top).toBeGreaterThanOrEqual(260); // old placement: at the tap point, over the bubble
    expect(below.left).toBe(100);
    const above = await tapAt(rectOf(560, 700), true);
    expect(above.top + H).toBeLessThanOrEqual(560); // no room below: above the bubble
    expect(above.left).toBe(400 - 248); // own messages: right edges line up
  });

  it('a tap on a link, the quote, or any control inside the bubble keeps its own meaning and opens no menu', () => {
    const { container } = mount(view({ body: { v: 1, t: 'text', text: 'see https://example.com ok' } as never }));
    const link = container.querySelector('a')!;
    expect(link).not.toBeNull();
    const bubble = container.querySelector('.bubble')!;
    fireEvent.pointerDown(link, { pointerType: 'touch', button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(link, { pointerType: 'touch' });
    fireEvent.click(link);
    expect(screen.queryByRole('menu')).toBeNull();
    const btn = document.createElement('button');
    bubble.appendChild(btn);
    fireEvent.pointerDown(btn, { pointerType: 'touch', button: 0 });
    fireEvent.click(btn);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keyboard: Enter, the Menu key and Shift+F10 on the focused bubble open the menu', async () => {
    const { container } = mount(view());
    const bubble = container.querySelector<HTMLElement>('.bubble')!;
    for (const ev of [{ key: 'Enter' }, { key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
      fireEvent.keyDown(bubble, ev);
      await screen.findByRole('menu');
      expect(document.activeElement).toBe(within(screen.getByRole('menu')).getAllByRole('menuitem')[0]);
      closeMenu(false);
    }
  });

  it('Copy puts the text on the clipboard and says so; it is offered for text only', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { container, unmount } = mount(view());
    fireEvent.contextMenu(container.querySelector('.bubble')!, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('hello there'));
    unmount();
    const photo = mount(view({ kind: 'photo', body: { v: 1, t: 'photo', mediaId: MID } as never }));
    fireEvent.contextMenu(photo.container.querySelector('.bubble')!, { clientX: 5, clientY: 5 });
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();
  });

  it('a long touch press starts selection mode (not the menu), a short tap or a moving finger does not', async () => {
    vi.useFakeTimers();
    const { container } = mount(view());
    const bubble = container.querySelector('.bubble')!;
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.pointerUp(bubble, { pointerType: 'touch' });
    act(() => void vi.advanceTimersByTime(1000));
    expect(selection.value).toBeNull();
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 10, clientY: 60 });
    act(() => void vi.advanceTimersByTime(1000));
    expect(selection.value).toBeNull();
    fireEvent.pointerDown(bubble, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(600));
    expect(selection.value?.items.size).toBe(1);
    expect(screen.queryByRole('menu')).toBeNull();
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
    const labels = [...dlg.querySelectorAll('button')].map((b) => b.querySelector('.dlg-act-label')?.textContent ?? b.textContent);
    expect(labels).toEqual(['Delete for everyone', 'Delete only for me', 'Cancel']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('received message: only "Delete for me" and Cancel', async () => {
    await open(view());
    const labels = [...screen.getByRole('dialog').querySelectorAll('button')].map((b) => b.querySelector('.dlg-act-label')?.textContent ?? b.textContent);
    expect(labels).toEqual(['Delete for me', 'Cancel']);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
  });

  it('own message in a chat I left: no "for everyone"', async () => {
    chatState = 'left';
    await open(view({ outgoing: true }));
    expect([...screen.getByRole('dialog').querySelectorAll('button')].map((b) => b.querySelector('.dlg-act-label')?.textContent ?? b.textContent)).toEqual(['Delete for me', 'Cancel']);
  });

  it('Cancel closes without calling the engine and returns focus to the bubble', async () => {
    const { container } = await open(view({ outgoing: true }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(overlays.value).toHaveLength(0)); // history.back() is async in jsdom
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('.bubble')));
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
    expect(fetchMock).toHaveBeenCalledWith(`/api/media/${MID}?msg=deleted`, expect.objectContaining({ method: 'DELETE' }));
    expect(forMe).not.toHaveBeenCalled();
  });

  it('a failing media delete does not fail the operation and is kept for a retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await open(view({ outgoing: true, kind: 'voice', body: { v: 1, t: 'voice', mediaId: MID } as never }));
    fireEvent.click(screen.getByText('Delete for everyone'));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    expect(localStorage.getItem('chat.blobDeletes')).toContain(MID);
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
      expect(container.querySelector('.msg-more, [role="button"], [tabindex]')).toBeNull();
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
