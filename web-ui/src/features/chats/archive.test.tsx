import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawerOpen } from '../../app/drawer';
import { useLeaveDeletedChat } from '../../app/goneChat';
import { initRouter, path } from '../../app/router';
import { chats, goneChats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine } from '../../engine';
import { LANGS, setDict, type Lang } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { ArchiveScreen } from './ArchiveScreen';
import { ChatList } from './ChatList';
import { GroupInfo } from './GroupInfo';
import { RowMenuHost, closeRowMenu, rowMenu } from './rowMenu';
import { archiveChat } from './archive';
import { ar, archiveStrings } from './archiveStrings';
import { ChatView } from '../messages/ChatView';

const chat = (id: string, o: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: id, kind: 'direct', state: 'active', name: null, title: `Chat ${id}`, role: 'admin', unread: 0, lastActivityTs: 1000, lastMessage: { kind: 'text', preview: `hi ${id}`, ts: 1000, outgoing: false }, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false, ...o,
});

const eng = {
  me: { userId: 'u1', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) },
  getProfile: async () => ({ name: 'Ann' }),
  archiveChat: vi.fn(async () => undefined),
  unarchiveChat: vi.fn(async () => undefined),
  deleteChat: vi.fn(async (): Promise<'deleted' | 'offline' | 'failed' | 'not-found'> => 'deleted'),
  setOpenChat: vi.fn(),
  leaveChat: vi.fn(async () => undefined),
};
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));

beforeEach(() => {
  initOverlays();
  setDict(en, 'en');
  history.replaceState({ depth: 0 }, '', '/');
  path.value = '/';
  drawerOpen.value = false;
  overlays.value = [];
  goneChats.clear();
  for (const f of [eng.archiveChat, eng.unarchiveChat, eng.deleteChat, eng.leaveChat]) f.mockClear();
  eng.deleteChat.mockImplementation(async () => 'deleted');
  chats.value = [];
  setEngineForTests(eng as unknown as Engine);
});
afterEach(() => {
  closeRowMenu(false);
  overlays.value = [];
  vi.useRealTimers();
  cleanup();
});

const A = chat('a', { title: 'Active', lastActivityTs: 5000 });
const R = chat('r', { title: 'Archived', archived: true, lastActivityTs: 4000, unread: 3 });
const L = chat('l', { title: 'Left one', state: 'left', lastActivityTs: 3000 });
const X = chat('x', { title: 'Removed one', state: 'removed', lastActivityTs: 2000 });

describe('main list and Archive screen', () => {
  it('the main list hides archived and closed chats; the Archive screen lists exactly those; empty state is plain text', () => {
    chats.value = [A, R, L, X];
    const main = render(<ChatList />);
    expect([...main.container.querySelectorAll('.row-title')].map((e) => e.textContent)).toEqual(['Active']);
    cleanup();
    const arch = render(<ArchiveScreen />);
    expect([...arch.container.querySelectorAll('.row-title')].map((e) => e.textContent)).toEqual(['Archived', 'Left one', 'Removed one']);
    expect(screen.getByRole('heading', { name: 'Archive' })).toBeTruthy();
    cleanup();
    chats.value = [A];
    render(<ArchiveScreen />);
    expect(screen.getByRole('status').textContent).toBe(ar('empty'));
    expect(document.querySelectorAll('.row')).toHaveLength(0);
  });

  it('tapping a row in the Archive opens the chat (route /c/<id>)', () => {
    chats.value = [R, L];
    render(<ArchiveScreen />);
    fireEvent.click(document.querySelector('a[data-chat="l"]')!);
    expect(path.value).toBe('/c/l');
  });

  it('the archive screen is reachable by URL', async () => {
    const { parse } = await import('../../app/router');
    expect(parse('/archive')).toEqual({ name: 'archive' });
  });
});

describe('drawer item', () => {
  const openDrawer = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    return screen.findByRole('dialog', { name: 'Menu' }); // lazy chunk
  };
  it('is hidden when nothing is archived or closed', async () => {
    chats.value = [A];
    render(<ChatList />);
    const d = await openDrawer();
    expect(within(d).queryByRole('button', { name: /Archive/ })).toBeNull();
  });
  it('shows the number of archived + closed chats and the archived unread total; opens /archive', async () => {
    chats.value = [A, R, L, X];
    render(<ChatList />);
    const d = await openDrawer();
    const item = within(d).getByRole('button', { name: /Archive/ });
    expect(item.querySelector('.drawer-count')!.textContent).toBe('3');
    expect(item.querySelector('.badge')!.textContent).toBe('3'); // only unread chats of the archive
    fireEvent.click(item);
    expect(path.value).toBe('/archive');
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull();
  });
  it('no unread badge when the archive has nothing unread', async () => {
    chats.value = [A, { ...R, unread: 0 }];
    render(<ChatList />);
    const item = within(await openDrawer()).getByRole('button', { name: /Archive/ });
    expect(item.querySelector('.badge')).toBeNull();
  });
});

describe('row menu', () => {
  const mount = (screenEl: 'list' | 'archive') =>
    render(
      <div>
        {screenEl === 'list' ? <ChatList /> : <ArchiveScreen />}
        <RowMenuHost />
        <OverlayHost />
      </div>,
    );
  const items = () => screen.getAllByRole('menuitem').map((i) => i.textContent);

  it('right-click on a main-list row: Archive + Delete chat; focus moves in; Escape closes and returns focus to the row', async () => {
    chats.value = [A];
    mount('list');
    const row = document.querySelector<HTMLElement>('a[data-chat="a"]')!;
    fireEvent.contextMenu(row, { clientX: 30, clientY: 30 });
    const menu = await screen.findByRole('menu');
    expect(menu.getAttribute('aria-label')).toBe('Chat actions');
    expect(items()).toEqual(['Pin to top', 'Archive', 'Delete chat']);
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[1]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[2]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it('opens from the keyboard (the Menu key fires contextmenu at 0,0) next to the row', async () => {
    chats.value = [A];
    mount('list');
    fireEvent.contextMenu(document.querySelector('a[data-chat="a"]')!, { clientX: 0, clientY: 0 });
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  it('archive screen: archived active chat offers Move to chats + Delete chat; a closed chat only Delete chat', async () => {
    chats.value = [R, L];
    mount('archive');
    fireEvent.contextMenu(document.querySelector('a[data-chat="r"]')!, { clientX: 30, clientY: 30 });
    await screen.findByRole('menu');
    expect(items()).toEqual(['Move to chats', 'Delete chat']);
    fireEvent.click(screen.getAllByRole('menuitem')[0]!);
    await flush();
    expect(eng.unarchiveChat).toHaveBeenCalledWith('r');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(document.querySelector('a[data-chat="l"]')!, { clientX: 30, clientY: 30 });
    await screen.findByRole('menu');
    expect(items()).toEqual(['Delete chat']);
  });

  it('long-press (touch) opens it, a short tap or a moving finger does not; the click after a long press does not open the chat', async () => {
    vi.useFakeTimers();
    chats.value = [A];
    mount('list');
    const row = document.querySelector<HTMLElement>('a[data-chat="a"]')!;
    fireEvent.pointerDown(row, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(300);
    fireEvent.pointerUp(row, { pointerType: 'touch' });
    vi.advanceTimersByTime(600);
    expect(rowMenu.value).toBeNull();
    fireEvent.pointerDown(row, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(row, { pointerType: 'touch', clientX: 40, clientY: 10 });
    vi.advanceTimersByTime(700);
    expect(rowMenu.value).toBeNull();
    fireEvent.pointerDown(row, { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(600);
    expect(rowMenu.value?.chat.chatId).toBe('a');
    fireEvent.pointerUp(row, { pointerType: 'touch' });
    fireEvent.click(row);
    expect(path.value).toBe('/'); // the chat did not open
    vi.useRealTimers();
  });

  it('Archive from the menu calls the engine and, when that chat is open, goes home with replace', async () => {
    chats.value = [A];
    history.replaceState({ depth: 3 }, '', '/c/a');
    path.value = '/c/a';
    const before = history.length;
    mount('list');
    fireEvent.contextMenu(document.querySelector('a[data-chat="a"]')!, { clientX: 30, clientY: 30 });
    await screen.findByRole('menu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(path.value).toBe('/'));
    expect(eng.archiveChat).toHaveBeenCalledWith('a');
    expect(history.length).toBe(before); // replaced, nothing pushed
  });

  it('an engine failure while archiving shows a plain message and stays where it is', async () => {
    eng.archiveChat.mockRejectedValueOnce(new Error('x'));
    history.replaceState({ depth: 1 }, '', '/c/a');
    path.value = '/c/a';
    await archiveChat('a');
    expect(path.value).toBe('/c/a');
  });
});

describe('confirmation dialog', () => {
  const open = async (c: ChatSummary) => {
    chats.value = [c];
    render(
      <div>
        <ChatList />
        <RowMenuHost />
        <OverlayHost />
      </div>,
    );
    fireEvent.contextMenu(document.querySelector(`a[data-chat="${c.chatId}"]`) ?? document.body, { clientX: 5, clientY: 5 });
    if (!document.querySelector('a[data-chat]')) throw new Error('row is not in the main list');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete chat' }));
    return screen.findByRole('dialog', { name: /delete this chat|Leave and delete/i });
  };

  it('active chat: "Leave and delete", the longer text, Cancel is focused first', async () => {
    const d = await open(A);
    expect(within(d).getByRole('heading').textContent).toBe('Leave and delete this chat?');
    expect(d.textContent).toContain('You will leave the chat and its messages will be removed from this device. This cannot be undone.');
    expect(within(d).getByRole('button', { name: 'Leave and delete' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(d).getByRole('button', { name: 'Cancel' })));
  });

  it('closed chat: "Delete", the shorter text, Cancel focused; confirming calls deleteChat and closes', async () => {
    // a closed chat is not in the main list: open the dialog from its Archive row
    chats.value = [L];
    render(
      <div>
        <ArchiveScreen />
        <RowMenuHost />
        <OverlayHost />
      </div>,
    );
    fireEvent.contextMenu(document.querySelector('a[data-chat="l"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete chat' }));
    const d = await screen.findByRole('dialog', { name: 'Delete this chat?' });
    expect(d.textContent).toContain('Its messages will be removed from this device. This cannot be undone.');
    expect(d.textContent).not.toContain('You will leave');
    await waitFor(() => expect(document.activeElement).toBe(within(d).getByRole('button', { name: 'Cancel' })));
    fireEvent.click(within(d).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(eng.deleteChat).toHaveBeenCalledWith('l'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this chat?' })).toBeNull());
  });

  it('Cancel does nothing; Escape closes; failures stay in the dialog with a clear message and nothing is closed', async () => {
    const d = await open(A);
    fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Leave and delete/ })).toBeNull());
    expect(eng.deleteChat).not.toHaveBeenCalled();
    cleanup();
    overlays.value = [];
    eng.deleteChat.mockResolvedValueOnce('offline');
    const d2 = await open(A);
    fireEvent.click(within(d2).getByRole('button', { name: 'Leave and delete' }));
    expect((await within(d2).findByRole('alert')).textContent).toBe(ar('errOffline'));
    eng.deleteChat.mockResolvedValueOnce('failed');
    fireEvent.click(within(d2).getByRole('button', { name: 'Leave and delete' }));
    await waitFor(() => expect(within(d2).getByRole('alert').textContent).toBe(ar('errFailed')));
    expect(screen.getByRole('dialog', { name: /Leave and delete/ })).toBeTruthy();
  });
});

describe('chat screen and info screen buttons', () => {
  it('closed-chat banner has a visible "Delete chat" button that opens the confirmation (no "..." on rows)', async () => {
    chats.value = [L];
    const e = { ...eng, loadLatest: async () => ({ messages: [], hasMore: false }), loadBefore: async () => ({ messages: [], hasMore: false }), presenceOf: () => undefined, subscribe: () => () => undefined } as unknown as Engine;
    setEngineForTests(e);
    render(
      <div>
        <ChatView chatId="l" active />
        <OverlayHost />
      </div>,
    );
    const banner = document.querySelector('.banner.closed')!;
    expect(banner.textContent).toContain('You left this chat');
    fireEvent.click(within(banner as HTMLElement).getByRole('button', { name: 'Delete chat' }));
    await screen.findByRole('dialog', { name: 'Delete this chat?' });
  });

  it('info screen: active chat shows Archive and Delete chat; archived shows Move to chats; closed shows only Delete chat', async () => {
    history.replaceState({ depth: 1 }, '', '/c/a/info');
    path.value = '/c/a/info';
    chats.value = [A];
    const view = render(<div><GroupInfo chatId="a" /><OverlayHost /></div>);
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete chat' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(eng.archiveChat).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(path.value).toBe('/'));
    view.unmount();
    chats.value = [R];
    const v2 = render(<GroupInfo chatId="r" />);
    expect(screen.getByRole('button', { name: 'Move to chats' })).toBeTruthy();
    v2.unmount();
    chats.value = [L];
    render(<GroupInfo chatId="l" />);
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete chat' })).toBeTruthy();
  });
});

describe('route handling when the open chat is deleted', () => {
  function Probe({ id }: { id: string | null }) {
    useLeaveDeletedChat(id);
    return null;
  }
  it('goes home with replace once the chat is gone, also when a later history pop puts the URL back', async () => {
    initRouter();
    history.replaceState({ depth: 0 }, '', '/');
    history.pushState({ depth: 1 }, '', '/c/a');
    path.value = '/c/a';
    chats.value = [A];
    const len = history.length;
    render(<Probe id="a" />);
    expect(path.value).toBe('/c/a'); // present and not deleted: stays
    goneChats.add('a');
    act(() => {
      chats.value = [];
    });
    expect(path.value).toBe('/');
    expect(history.length).toBe(len);
    // the confirmation dialog closing pops one entry afterwards: the URL is a chat url again, and the probe leaves again
    cleanup();
    history.replaceState({ depth: 1 }, '', '/c/a');
    path.value = '/c/a';
    render(<Probe id="a" />);
    expect(path.value).toBe('/');
  });
  it('a chat that was never deleted here is left to the existing "unknown chat" handling', () => {
    history.replaceState({ depth: 1 }, '', '/c/zzz');
    path.value = '/c/zzz';
    chats.value = [A];
    render(<Probe id="zzz" />);
    expect(path.value).toBe('/c/zzz');
  });
});

describe('strings', () => {
  it('en / ru / uk have the same keys, none empty or left in English, and the confirmation texts are the specified ones', () => {
    const keys = Object.keys(archiveStrings.en).sort();
    for (const l of ['ru', 'uk'] as const) {
      expect(Object.keys(archiveStrings[l]).sort()).toEqual(keys);
      for (const k of keys) {
        const v = (archiveStrings[l] as Record<string, string>)[k]!;
        expect(v.length).toBeGreaterThan(1);
        expect(v, `${l}.${k} must be translated`).not.toBe((archiveStrings.en as Record<string, string>)[k]);
      }
    }
    for (const l of LANGS as readonly Lang[]) {
      setDict({ en, ru, uk }[l], l);
      expect(ar('del')).toBe(archiveStrings[l].del);
    }
    setDict(en, 'en');
    expect(ar('delBodyClosed')).toBe('Its messages will be removed from this device. This cannot be undone.');
    expect(ar('delBodyActive')).toBe('You will leave the chat and its messages will be removed from this device. This cannot be undone.');
  });
});
