import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawerOpen } from '../../app/drawer';
import { path } from '../../app/router';
import { chatTab, chats, folderState, lockCleanup, setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import { type ChatFoldersState, type ChatSummary, type Engine, MAX_PINS } from '../../engine';
import { LANGS, setDict, type Lang } from '../../i18n';
import en from '../../i18n/en.json';
import { overlays, initOverlays } from '../../ui/overlays';
import { ChatList } from './ChatList';
import { FoldersScreen } from './FoldersScreen';
import { RowMenuHost, closeRowMenu } from './rowMenu';
import { foldersStrings, fs } from './foldersStrings';
import { Settings } from '../settings/Settings';
import { parse } from '../../app/router';

const chat = (id: string, o: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: id, kind: 'direct', state: 'active', name: null, title: `Chat ${id}`, role: 'admin', unread: 0, lastActivityTs: 1000, lastMessage: { kind: 'text', preview: `hi ${id}`, ts: 1000, outgoing: false }, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false, ...o,
});
const A = chat('a', { lastActivityTs: 5000 });
const B = chat('b', { lastActivityTs: 4000, unread: 2 });
const C = chat('c', { lastActivityTs: 3000, unread: 1 });
const D = chat('d', { lastActivityTs: 2000 });

const eng = {
  me: { userId: 'u1', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) },
  getProfile: async () => ({ name: 'Ann' }),
  pinChat: vi.fn<(a0: string, a1?: string | null) => Promise<void>>(async () => undefined),
  unpinChat: vi.fn<(a0: string, a1?: string | null) => Promise<void>>(async () => undefined),
  createChatFolder: vi.fn<(a0: string) => Promise<string>>(async () => 'new'),
  renameChatFolder: vi.fn<(a0: string, a1: string) => Promise<void>>(async () => undefined),
  deleteChatFolder: vi.fn<(a0: string) => Promise<void>>(async () => undefined),
  setChatFolderChats: vi.fn<(a0: string, a1: string[]) => Promise<void>>(async () => undefined),
  reorderChatFolders: vi.fn<(a0: string[]) => Promise<void>>(async () => undefined),
  setOpenChat: vi.fn(),
  getShowPresence: async () => true,
  listInvites: async () => [],
};
const st = (s: Partial<ChatFoldersState>) => (folderState.value = { pins: [], folders: [], ...s });
const titles = () => [...document.querySelectorAll('.row-title')].map((e) => e.textContent);

beforeEach(() => {
  initOverlays();
  setDict(en, 'en');
  history.replaceState({ depth: 0 }, '', '/');
  path.value = '/';
  drawerOpen.value = false;
  overlays.value = [];
  lockCleanup();
  toasts.value = [];
  for (const f of Object.values(eng)) if (typeof f === 'function' && 'mockClear' in f) (f as ReturnType<typeof vi.fn>).mockClear();
  chats.value = [A, B, C, D];
  setEngineForTests(eng as unknown as Engine);
});
afterEach(() => {
  closeRowMenu(false);
  overlays.value = [];
  cleanup();
});

describe('chat list with pins and folders', () => {
  it('without folders the list looks as before: no tab row, no pin icons', () => {
    render(<ChatList />);
    expect(document.querySelector('.folder-tabs')).toBeNull();
    expect(titles()).toEqual(['Chat a', 'Chat b', 'Chat c', 'Chat d']);
    expect(document.querySelector('.row-pin')).toBeNull();
  });

  it('pinned chats come first (newest pin first) and show a pin where no unread badge is', () => {
    st({ pins: ['d', 'b'] });
    render(<ChatList />);
    expect(titles()).toEqual(['Chat d', 'Chat b', 'Chat a', 'Chat c']);
    const pin = (id: string) => document.querySelector(`a[data-chat="${id}"] .row-pin`);
    expect(pin('d')).toBeTruthy();
    expect(pin('b')).toBeNull(); // b has unread: the badge wins
    expect(pin('a')).toBeNull();
  });

  it('tabs appear only with a folder; a folder tab lists its chats with its own pins; unread per other tab', () => {
    st({ pins: ['a'], folders: [{ id: 'f1', name: 'Family', chatIds: ['b', 'c', 'd'], pins: ['c'] }] });
    render(<ChatList />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((x) => x.textContent)).toEqual(['All', 'Family3']);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(titles()[0]).toBe('Chat a'); // All pins
    fireEvent.click(tabs[1]!);
    expect(titles()).toEqual(['Chat c', 'Chat b', 'Chat d']);
    expect(screen.getAllByRole('tab')[1]!.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('a[data-chat="c"] .row-pin')).toBeNull(); // c has an unread badge
    expect(within(screen.getAllByRole('tab')[0]!).getByLabelText('3')).toBeTruthy(); // unread of All, shown on the tab not on screen
  });

  it('arrow keys move between tabs', () => {
    st({ folders: [{ id: 'f1', name: 'F', chatIds: ['b'], pins: [] }] });
    render(<ChatList />);
    fireEvent.keyDown(screen.getAllByRole('tab')[0]!, { key: 'ArrowRight' });
    expect(chatTab.value).toBe('f1');
  });

  it('a removed folder falls back to All; an empty folder says so', () => {
    st({ folders: [{ id: 'f1', name: 'F', chatIds: [], pins: [] }] });
    chatTab.value = 'f1';
    render(<ChatList />);
    expect(screen.getByText(fs('emptyTab'))).toBeTruthy();
    act(() => {
      st({});
    });
    expect(titles()).toEqual(['Chat a', 'Chat b', 'Chat c', 'Chat d']);
    expect(document.querySelector('.folder-tabs')).toBeNull();
  });

  it('a pin moves the row to the top (FLIP transform on the moved row)', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return this.parentElement ? [...this.parentElement.children].indexOf(this) * 72 : 0; } });
    render(<ChatList />);
    await act(() => {
      st({ pins: ['d'] });
    });
    await waitFor(() => expect((document.querySelector('li[data-id="d"]') as HTMLElement).style.transition).toContain('transform'));
    expect(titles()[0]).toBe('Chat d');
    await new Promise((r) => setTimeout(r, 150));
  });
});

describe('row menu: pin / unpin within the current tab', () => {
  const open = (id: string) => {
    fireEvent.contextMenu(document.querySelector(`a[data-chat="${id}"]`)!, { clientX: 30, clientY: 30 });
    return screen.getByRole('menu');
  };
  const view = () => render(<><ChatList /><RowMenuHost /></>);

  it('Pin on All pins in the All tab; the item has an icon', () => {
    view();
    const m = open('a');
    const item = within(m).getByRole('menuitem', { name: 'Pin to top' });
    expect(item.querySelector('svg')).toBeTruthy();
    fireEvent.click(item);
    expect(eng.pinChat).toHaveBeenCalledWith('a', null);
  });

  it('Unpin shows for a pinned chat; inside a folder tab the folder id is used', () => {
    st({ pins: ['a'], folders: [{ id: 'f1', name: 'F', chatIds: ['b', 'c'], pins: ['b'] }] });
    view();
    fireEvent.click(within(open('a')).getByRole('menuitem', { name: 'Unpin' }));
    expect(eng.unpinChat).toHaveBeenCalledWith('a', null);
    fireEvent.click(screen.getAllByRole('tab')[1]!);
    fireEvent.click(within(open('b')).getByRole('menuitem', { name: 'Unpin' }));
    expect(eng.unpinChat).toHaveBeenCalledWith('b', 'f1');
    fireEvent.click(within(open('c')).getByRole('menuitem', { name: 'Pin to top' }));
    expect(eng.pinChat).toHaveBeenCalledWith('c', 'f1');
  });

  it('at the limit a toast explains and nothing is sent', () => {
    chats.value = Array.from({ length: 8 }, (_, i) => chat('x' + i, { lastActivityTs: 100 - i }));
    st({ pins: ['x0', 'x1', 'x2', 'x3', 'x4'].slice(0, MAX_PINS) });
    view();
    fireEvent.click(within(open('x6')).getByRole('menuitem', { name: 'Pin to top' }));
    expect(eng.pinChat).not.toHaveBeenCalled();
    expect(toasts.value.map((x) => x.text)).toContain(fs('maxPins'));
  });
});

describe('folders settings screen', () => {
  it('is reachable by URL and from Settings only (nothing on the main list)', () => {
    expect(parse('/folders')).toEqual({ name: 'folders' });
    render(<Settings />);
    fireEvent.click(screen.getByRole('button', { name: fs('open') }));
    expect(path.value).toBe('/folders');
  });

  it('adds, renames, reorders, deletes and picks chats through the Engine', async () => {
    st({ folders: [{ id: 'f1', name: 'One', chatIds: ['a'], pins: [] }, { id: 'f2', name: 'Two', chatIds: [], pins: [] }] });
    render(<FoldersScreen />);
    const add = screen.getByLabelText(fs('newName'));
    fireEvent.input(add, { target: { value: ' New ' } });
    fireEvent.submit(add.closest('form')!);
    expect(eng.createChatFolder).toHaveBeenCalledWith(' New ');
    const inputs = screen.getAllByLabelText(fs('rename'));
    fireEvent.input(inputs[0]!, { target: { value: 'Uno' } });
    fireEvent.submit(inputs[0]!.closest('form')!);
    expect(eng.renameChatFolder).toHaveBeenCalledWith('f1', 'Uno');
    fireEvent.click(screen.getAllByLabelText(fs('down'))[0]!);
    expect(eng.reorderChatFolders).toHaveBeenCalledWith(['f2', 'f1']);
    expect((screen.getAllByLabelText(fs('up'))[0] as HTMLButtonElement).disabled).toBe(true);
    // picker
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(fs('chooseChats')) })[0]!);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false, false]);
    fireEvent.click(boxes[2]!);
    fireEvent.click(screen.getByRole('button', { name: fs('save') }));
    await waitFor(() => expect(eng.setChatFolderChats).toHaveBeenCalledWith('f1', ['a', 'c']));
    // delete asks first
    fireEvent.click(screen.getAllByRole('button', { name: fs('del') })[0]!);
    expect(eng.deleteChatFolder).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: fs('del') })[0]!);
    expect(eng.deleteChatFolder).toHaveBeenCalledWith('f1');
  });
});

describe('strings', () => {
  it('en, ru and uk define the same keys with no empty value and the same placeholders', () => {
    const keys = Object.keys(foldersStrings.en).sort();
    for (const l of LANGS as readonly Lang[]) {
      expect(Object.keys(foldersStrings[l]).sort()).toEqual(keys);
      for (const k of keys) {
        const v = (foldersStrings[l] as Record<string, string>)[k]!;
        expect(v.length).toBeGreaterThan(0);
        expect(v.match(/\{\w+\}/g) ?? []).toEqual((foldersStrings.en as Record<string, string>)[k]!.match(/\{\w+\}/g) ?? []);
      }
    }
  });
});
