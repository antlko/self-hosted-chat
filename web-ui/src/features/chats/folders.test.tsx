import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawerOpen } from '../../app/drawer';
import { path } from '../../app/router';
import { chatTab, chats, folderState, lockCleanup, setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import { type ChatFolder, type ChatSummary, type Engine, MAX_PINS } from '../../engine';
import { LANGS, setDict, type Lang } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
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
  reorderChatTabs: vi.fn<(a0: string[]) => Promise<void>>(async () => undefined),
  setChatFolderFilters: vi.fn<(a0: string, a1: { direct: boolean; groups: boolean }) => Promise<void>>(async () => undefined),
  reorderPinnedChats: vi.fn<(a0: string[], a1?: string | null) => Promise<void>>(async () => undefined),
  setOpenChat: vi.fn(),
  getShowPresence: async () => true,
  listInvites: async () => [],
};
type TestFolder = Omit<ChatFolder, 'direct' | 'groups'> & Partial<Pick<ChatFolder, 'direct' | 'groups'>>;
const st = (s: { pins?: string[]; folders?: TestFolder[]; allIndex?: number }) => (folderState.value = { pins: [], allIndex: 0, ...s, folders: (s.folders ?? []).map((f) => ({ direct: false, groups: false, ...f })) });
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

  it('switching tabs slides the new list in from the side of its tab and the old one out the other way (opacity-only under low effects)', async () => {
    st({ folders: [{ id: 'f1', name: 'F', chatIds: ['b'], pins: [] }] });
    const calls: { kf: Keyframe[]; ghost: boolean }[] = [];
    const orig = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = function (this: HTMLElement, kf: Keyframe[]) {
      calls.push({ kf, ghost: this.classList.contains('tab-ghost') });
      return {} as Animation;
    } as typeof orig;
    const lists = () => calls.filter((c) => !c.ghost);
    try {
      render(<ChatList />);
      fireEvent.click(screen.getAllByRole('tab')[1]!);
      await waitFor(() => expect(lists().length).toBe(1));
      expect(lists()[0]!.kf[0]!.transform).toMatch(/^translateX\(\d+px\)$/); // the new tab is to the right: the list comes from the right, over the list's width
      const out = calls.find((c) => c.ghost)!; // the old rows leave to the left
      expect(out.kf[1]!.transform).toMatch(/^translateX\(-\d+px\)$/);
      fireEvent.click(screen.getAllByRole('tab')[0]!);
      await waitFor(() => expect(lists().length).toBe(2));
      expect(lists()[1]!.kf[0]!.transform).toMatch(/^translateX\(-\d+px\)$/);
      document.documentElement.setAttribute('data-lowfx', '');
      const ghosts = calls.filter((c) => c.ghost).length;
      fireEvent.click(screen.getAllByRole('tab')[1]!);
      await waitFor(() => expect(lists().length).toBe(3));
      expect(lists()[2]!.kf[0]!.transform).toBe('none');
      expect(calls.filter((c) => c.ghost).length).toBe(ghosts); // no copy of the old rows, no move
    } finally {
      document.documentElement.removeAttribute('data-lowfx');
      HTMLElement.prototype.animate = orig;
    }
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
    fireEvent.click(screen.getByTestId('folder-create')); // the name field is revealed by the "Create folder" row
    const add = screen.getByLabelText(fs('newName'));
    fireEvent.input(add, { target: { value: ' New ' } });
    fireEvent.submit(add.closest('form')!);
    expect(eng.createChatFolder).toHaveBeenCalledWith(' New ');
    // the built-in "All" tab is the first row (it can be moved too); "One" is the second
    fireEvent.click(screen.getAllByLabelText(fs('down'))[1]!);
    expect(eng.reorderChatTabs).toHaveBeenCalledWith(['all', 'f2', 'f1']);
    expect((screen.getAllByLabelText(fs('up'))[0] as HTMLButtonElement).disabled).toBe(true);
    // tapping a folder opens its edit view: rename
    fireEvent.click(document.querySelector<HTMLElement>('.folder-item[data-id="f1"] .fl-open')!);
    const input = screen.getByLabelText(fs('rename'));
    fireEvent.input(input, { target: { value: 'Uno' } });
    fireEvent.submit(input.closest('form')!);
    expect(eng.renameChatFolder).toHaveBeenCalledWith('f1', 'Uno');
    // picker
    fireEvent.click(screen.getByRole('button', { name: new RegExp(fs('chooseChats')) }));
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false, false]); // the chats only; the categories are switches of the edit view
    fireEvent.click(boxes[2]!);
    fireEvent.click(screen.getByRole('button', { name: fs('save') }));
    await waitFor(() => expect(eng.setChatFolderChats).toHaveBeenCalledWith('f1', ['a', 'c']));
    // delete asks first
    fireEvent.click(await screen.findByRole('button', { name: fs('delFolder') }));
    expect(eng.deleteChatFolder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: fs('del') }));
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

describe('folder categories, movable "All" tab, pinned order (UI)', () => {
  const G1 = chat('g1', { kind: 'group', lastActivityTs: 900 });
  const G2 = chat('g2', { kind: 'group', lastActivityTs: 800 });
  beforeEach(() => {
    chats.value = [A, B, G1, G2];
  });
  const tabNames = () => [...document.querySelectorAll('.folder-tab bdi')].map((e) => e.textContent);

  it('a folder with only "Groups" lists only groups; explicit chats are added on top; "Direct" lists 1:1 chats; both = everything', () => {
    st({ folders: [{ id: 'g', name: 'Groups', chatIds: [], pins: [], groups: true }] });
    chatTab.value = 'g';
    render(<ChatList />);
    expect(titles()).toEqual(['Chat g1', 'Chat g2']);
    cleanup();
    st({ folders: [{ id: 'g', name: 'Groups', chatIds: ['b'], pins: [], groups: true }] });
    render(<ChatList />);
    expect(titles().sort()).toEqual(['Chat b', 'Chat g1', 'Chat g2']);
    cleanup();
    st({ folders: [{ id: 'g', name: 'Direct', chatIds: [], pins: [], direct: true }] });
    render(<ChatList />);
    expect(titles()).toEqual(['Chat a', 'Chat b']);
    cleanup();
    st({ folders: [{ id: 'g', name: 'Both', chatIds: [], pins: [], direct: true, groups: true }] });
    render(<ChatList />);
    expect(titles()).toHaveLength(4);
    chatTab.value = 'all';
  });

  it('a folder without categories keeps listing only its chosen chats (older records)', () => {
    st({ folders: [{ id: 'g', name: 'Old', chatIds: ['g1'], pins: [] }] });
    chatTab.value = 'g';
    render(<ChatList />);
    expect(titles()).toEqual(['Chat g1']);
    chatTab.value = 'all';
  });

  it('unread of a folder tab counts what its categories include', () => {
    st({ folders: [{ id: 'g', name: 'Direct', chatIds: [], pins: [], direct: true }] });
    chatTab.value = 'all';
    render(<ChatList />);
    expect(document.querySelector('.folder-tab[data-tab="g"] .folder-unread')?.textContent).toBe('2'); // B has 2 unread, groups none
  });

  it('the "All" tab sits where allIndex says (first by default)', () => {
    st({ folders: [{ id: 'f1', name: 'Chats', chatIds: [], pins: [], direct: true }, { id: 'f2', name: 'Groups', chatIds: [], pins: [], groups: true }] });
    render(<ChatList />);
    expect(tabNames()).toEqual(['All', 'Chats', 'Groups']);
    cleanup();
    st({ allIndex: 2, folders: [{ id: 'f1', name: 'Chats', chatIds: [], pins: [], direct: true }, { id: 'f2', name: 'Groups', chatIds: [], pins: [], groups: true }] });
    render(<ChatList />);
    expect(tabNames()).toEqual(['Chats', 'Groups', 'All']);
  });

  it('settings: the folder editor has the two category switches (saved at once); the picker shows what they include as fixed', async () => {
    st({ folders: [{ id: 'f1', name: 'Mine', chatIds: [], pins: [] }] });
    render(<FoldersScreen />);
    fireEvent.click(document.querySelector<HTMLElement>('.folder-item .fl-open')!);
    const direct = screen.getByTestId('folder-direct');
    const groups = screen.getByTestId('folder-groups');
    expect([direct.getAttribute('aria-checked'), groups.getAttribute('aria-checked')]).toEqual(['false', 'false']);
    fireEvent.click(groups);
    expect(groups.getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(eng.setChatFolderFilters).toHaveBeenCalledWith('f1', { direct: false, groups: true }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(fs('chooseChats')) }));
    const rows = [...document.querySelectorAll<HTMLInputElement>('.pick-list input')];
    expect(rows.map((r) => [r.checked, r.disabled])).toEqual([[false, false], [false, false], [true, true], [true, true]]); // a, b | g1, g2: automatic = checked and fixed
  });

  it('settings: the "All" row can be moved; the order sent includes "all"', () => {
    st({ folders: [{ id: 'f1', name: 'One', chatIds: [], pins: [] }, { id: 'f2', name: 'Two', chatIds: [], pins: [] }] });
    render(<FoldersScreen />);
    const all = screen.getByTestId('folder-all');
    expect((within(all).getByLabelText(fs('up')) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(all).getByLabelText(fs('down')));
    expect(eng.reorderChatTabs).toHaveBeenCalledWith(['f1', 'all', 'f2']);
  });

  it('pinned order: the list shows the pins in the stored order; Alt+Down / Alt+Up move a pinned row and persist', async () => {
    st({ pins: ['b', 'a', 'g1'] });
    render(<ChatList />);
    expect(titles().slice(0, 3)).toEqual(['Chat b', 'Chat a', 'Chat g1']);
    const rowA = document.querySelector<HTMLElement>('a[data-chat="a"]')!;
    expect(rowA.getAttribute('aria-keyshortcuts')).toContain('Alt+ArrowDown');
    fireEvent.keyDown(rowA, { key: 'ArrowDown', altKey: true });
    await waitFor(() => expect(eng.reorderPinnedChats).toHaveBeenCalledWith(['b', 'g1', 'a'], null));
    fireEvent.keyDown(document.querySelector<HTMLElement>('a[data-chat="b"]')!, { key: 'ArrowUp', altKey: true }); // already first: nothing
    expect(eng.reorderPinnedChats).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.querySelector<HTMLElement>('a[data-chat="g2"]')!, { key: 'ArrowUp', altKey: true }); // not pinned: nothing
    expect(eng.reorderPinnedChats).toHaveBeenCalledTimes(1);
  });

  it('row menu of a pinned chat offers Move up / Move down where possible', async () => {
    st({ pins: ['b', 'a', 'g1'] });
    render(
      <>
        <ChatList />
        <RowMenuHost />
      </>,
    );
    fireEvent.contextMenu(document.querySelector('a[data-chat="a"]')!, { clientX: 5, clientY: 5 });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: fs('down') }));
    await waitFor(() => expect(eng.reorderPinnedChats).toHaveBeenCalledWith(['b', 'g1', 'a'], null));
    closeRowMenu(false);
    fireEvent.contextMenu(document.querySelector('a[data-chat="b"]')!, { clientX: 5, clientY: 5 });
    const m2 = await screen.findByRole('menu');
    expect(within(m2).queryByRole('menuitem', { name: fs('up') })).toBeNull(); // first pin: cannot go up
    expect(within(m2).queryByRole('menuitem', { name: fs('down') })).not.toBeNull();
  });

  it('the preview of a photo / file / voice message has an accent label, text stays plain', () => {
    chats.value = [
      chat('p', { lastMessage: { kind: 'photo', preview: '', ts: 1, outgoing: false } }),
      chat('q', { lastMessage: { kind: 'photo', preview: 'sunset', ts: 1, outgoing: false } }),
      chat('r', { lastMessage: { kind: 'file', preview: 'a.pdf', ts: 1, outgoing: false } }),
      chat('s', { lastMessage: { kind: 'voice', preview: '0:12', ts: 1, outgoing: false } }),
      chat('t'),
    ];
    render(<ChatList />);
    const pv = (id: string) => document.querySelector(`a[data-chat="${id}"] .row-preview`)!;
    expect(pv('p').querySelector('.pv-label')?.textContent).toBe('Photo');
    expect(pv('p').textContent).toBe('Photo');
    expect(pv('q').querySelector('.pv-label')?.textContent).toBe('Photo');
    expect(pv('q').textContent).toBe('Photo sunset');
    expect(pv('r').textContent).toBe('File a.pdf');
    expect(pv('s').querySelector('.pv-label')?.textContent).toBe('Voice message');
    expect(pv('t').querySelector('.pv-label')).toBeNull();
  });
});

describe('folder summary and picker labels', () => {
  const summary = () => [...document.querySelectorAll('[data-testid="folder-summary"]')].map((e) => e.textContent);
  const fold = (id: string, o: Partial<TestFolder>): TestFolder => ({ id, name: id, chatIds: [], pins: [], ...o });

  it('says what each folder includes, in en', () => {
    chats.value = [A, B, chat('g1', { kind: 'group' })];
    st({ folders: [fold('f0', {}), fold('f1', { chatIds: ['a'] }), fold('f2', { chatIds: ['a', 'b'] }), fold('f3', { direct: true }), fold('f4', { groups: true }), fold('f5', { direct: true, chatIds: ['a', 'g1'] }), fold('f6', { direct: true, groups: true })] });
    render(<FoldersScreen />);
    expect(summary()).toEqual(['No chats yet', '1 chat', '2 chats', 'All direct chats', 'All groups', 'All direct chats + 1 chat', 'All direct chats + All groups']);
    expect(document.body.textContent).not.toMatch(/\(0 chats\)|1 chats/);
  });

  it('uses the plural forms of ru and uk', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`);
    chats.value = [];
    st({ folders: [1, 2, 5, 21].map((n) => fold(`f${n}`, { chatIds: ids(n) })) });
    for (const [l, want] of [['ru', ['1 чат', '2 чата', '5 чатов', '21 чат']], ['uk', ['1 чат', '2 чати', '5 чатів', '21 чат']]] as const) {
      setDict(l === 'ru' ? ru : uk, l);
      const { unmount } = render(<FoldersScreen />);
      expect(summary()).toEqual(want);
      unmount();
    }
    setDict(en, 'en');
    st({ folders: [fold('d', { direct: true }), fold('e', {})] });
    setDict(ru, 'ru');
    render(<FoldersScreen />);
    expect(summary()).toEqual([foldersStrings.ru.sumDirect, foldersStrings.ru.sumNone]);
  });

  it('the manual picker shows the same fallback title as the chat list for an untitled chat', () => {
    chats.value = [A, chat('w', { title: null, waitingForJoin: true })];
    st({ folders: [fold('f1', {})] });
    render(<FoldersScreen />);
    fireEvent.click(document.querySelector<HTMLElement>('.folder-item .fl-open')!);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(fs('chooseChats')) }));
    const labels = [...document.querySelectorAll('.pick-list label')].map((l) => l.textContent);
    expect(labels).toEqual(['Chat a', en['chats.untitled']]);
  });
});
