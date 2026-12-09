import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { path } from '../../app/router';
import { chats, setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import { EngineError, type ChatSummary, type Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { PRESETS } from './model';
import { WallpaperStore } from './store';

const { holder } = vi.hoisted(() => ({ holder: { store: null as unknown } }));
vi.mock('./instance', () => ({
  get wallpapers() {
    return holder.store;
  },
}));
vi.mock('./image', () => ({ processPhoto: vi.fn(async () => new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9])) }));

import { WallpaperPicker } from './Picker';
import { WallpaperLayer } from './Layer';
import { applyBatch } from './sync';

configure({ asyncUtilTimeout: 5000 }); // the full suite runs many jsdom workers at once; waits stay condition-based
const noopSealer = { seal: async (_l: string, p: Uint8Array) => p, open: async (_l: string, b: Uint8Array) => b };
const chat = (id: string, kind = 'direct'): ChatSummary => ({ chatId: id, kind, state: 'active', name: null, title: id, role: 'admin', unread: 0, lastActivityTs: 1, lastMessage: null, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false }) as unknown as ChatSummary;
const wrow = (seq: number, id: string, kind = 'preset') => ({ seq, clientMsgId: `c${seq}`, senderUserId: 'peer', kind: 'wallpaper', state: 'ok', body: { v: 1, t: 'wallpaper', kind, id, blur: 10, dim: 20, pattern: true, at: 100 + seq } });
let store: WallpaperStore;
let enqueue: ReturnType<typeof vi.fn>;
let idb = new IDBFactory();
const tile = (name: RegExp | string) => screen.getByRole('radio', { name });
const ready = () => waitFor(() => expect(tile('Sky')).toHaveProperty('disabled', false));
const applyBtn = () => screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
const both = () => screen.getByRole('switch', { name: 'For both' }) as HTMLInputElement;
const written = async (id: string) => (await store.load(id)).source;

beforeEach(() => {
  idb = new IDBFactory();
  setDict(en, 'en');
  chats.value = [chat('a'), chat('b'), chat('g', 'group')];
  store = new WallpaperStore(noopSealer, () => idb);
  holder.store = store;
  enqueue = vi.fn(async () => 'cm1');
  setEngineForTests({
    me: { userId: 'me' },
    getChat: (id: string) => chats.value.find((c) => c.chatId === id),
    findMessage: async () => ({ seq: null, status: 'pending' }),
    enqueueBody: enqueue,
    retrySend: vi.fn(),
    subscribe: () => () => undefined,
  } as unknown as Engine);
  path.value = '/c/a/background';
  toasts.value = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WallpaperPicker (draft)', () => {
  it('radio tiles with localized labels; "no background" is selected by default; preview is aria-hidden', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    expect(screen.getAllByRole('radio')).toHaveLength(PRESETS.length + 1);
    expect(tile('No background (default)').getAttribute('aria-checked')).toBe('true');
    expect(tile('Sky').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('wp-preview').getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('radiogroup', { name: 'Backgrounds' })).toBeTruthy();
  });
  it('tweaks change the preview live but nothing is written or sent until Apply; closing discards the draft', async () => {
    const r = render(<WallpaperPicker chatId="a" />);
    await ready();
    expect(screen.getByTestId('wp-preview').querySelector('.wp-art')).toBeNull();
    fireEvent.click(tile('Sky'));
    fireEvent.input(screen.getByLabelText('Blur'), { target: { value: '50' } });
    fireEvent.input(screen.getByLabelText('Dim'), { target: { value: '30' } });
    expect(tile('Sky').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('wp-preview').querySelector<HTMLElement>('.wp-art')!.style.filter).toBe('blur(7px)');
    expect(screen.getByTestId('wp-preview').querySelector<HTMLElement>('.wp-dim')!.style.opacity).toBe('0.3');
    await new Promise((x) => setTimeout(x, 300)); // longer than any debounce a regression could bring back
    expect(enqueue).not.toHaveBeenCalled();
    expect(await written('a')).toBe('none');
    r.unmount();
    await new Promise((x) => setTimeout(x, 50));
    expect(await written('a')).toBe('none');
    expect(enqueue).not.toHaveBeenCalled();
    expect(path.value).toBe('/c/a/background'); // no navigation, no prompt
  });
  it('Apply is disabled while the draft equals the effective value', async () => {
    await applyBatch('a', [wrow(3, 'sky')] as never);
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky').getAttribute('aria-checked')).toBe('true'));
    expect(applyBtn().disabled).toBe(true);
    fireEvent.input(screen.getByLabelText('Blur'), { target: { value: '55' } });
    expect(applyBtn().disabled).toBe(false);
    fireEvent.input(screen.getByLabelText('Blur'), { target: { value: '10' } });
    expect(applyBtn().disabled).toBe(true);
  });
  it('"For both" is on by default in a direct chat and hidden in a group; the hint follows the mode', async () => {
    const r = render(<WallpaperPicker chatId="a" />);
    await ready();
    expect(both().checked).toBe(true);
    expect(screen.getByTestId('wp-hint').textContent).toMatch(/same background/);
    fireEvent.click(both());
    expect(both().checked).toBe(false);
    expect(screen.getByTestId('wp-hint').textContent).toBe('Only on this device');
    r.unmount();
    path.value = '/c/g/background';
    render(<WallpaperPicker chatId="g" />);
    await ready();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('wp-hint').textContent).toBe('Only on this device');
  });
  it('Apply for both queues ONE sealed wallpaper body, then closes the screen', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    fireEvent.click(tile('Sky'));
    fireEvent.input(screen.getByLabelText('Dim'), { target: { value: '30' } });
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ t: 'wallpaper', kind: 'preset', id: 'sky', dim: 30, pattern: true });
    expect(await written('a')).toBe('pending');
    expect(await written('b')).toBe('none');
  });
  it('"Default" + For both sends kind none', async () => {
    await applyBatch('a', [wrow(3, 'sky')] as never);
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(tile('No background (default)'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ t: 'wallpaper', kind: 'none', id: '' });
  });
  it('For me only: saved locally, nothing is sent', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    fireEvent.click(both());
    fireEvent.click(tile('Mint'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(enqueue).not.toHaveBeenCalled();
    expect(await store.load('a')).toMatchObject({ source: 'local', wp: { id: 'mint' } });
    expect((await store.load('b')).source).toBe('none');
  });
  it('a failed send shows a localized toast, keeps the draft and the screen, and writes nothing', async () => {
    enqueue.mockRejectedValueOnce(new EngineError('PASSIVE_TAB', 'x'));
    render(<WallpaperPicker chatId="a" />);
    await ready();
    fireEvent.click(tile('Sky'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(toasts.value.map((t) => t.text)).toContain('Another tab is active. Use that one to change the background.'));
    expect(path.value).toBe('/c/a/background');
    expect(tile('Sky').getAttribute('aria-checked')).toBe('true');
    expect(applyBtn().disabled).toBe(false);
    expect(await written('a')).toBe('none');
  });
  it('a photo is for me only: the switch is forced off with a hint, Apply saves it locally and sends nothing', async () => {
    const { processPhoto } = await import('./image');
    const { AvatarError } = await import('../profile/avatarImage');
    render(<WallpaperPicker chatId="a" />);
    await ready();
    const input = screen.getByTestId('wp-file') as HTMLInputElement;
    vi.mocked(processPhoto).mockRejectedValueOnce(new AvatarError('not-image'));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('That file is not a picture we can use.'));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(tile('Your photo').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByRole('status').textContent).toBe('');
    expect(both().checked).toBe(false);
    expect(both().disabled).toBe(true);
    expect(screen.getByTestId('wp-hint').textContent).toBe('Photos are only shown to you.');
    expect(await written('a')).toBe('none'); // draft only
    fireEvent.click(tile('Sky')); // back to a preset: the switch is available again, still on
    expect(both().checked).toBe(true);
    fireEvent.click(tile('Your photo'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(enqueue).not.toHaveBeenCalled();
    expect((await store.load('a')).wp.kind).toBe('photo');
    expect((await store.load('b')).wp.kind).toBe('none');
  });
  it('"Reset (for me)" removes only my override; it is disabled without one', async () => {
    await applyBatch('a', [wrow(3, 'sky')] as never);
    await store.save('a', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Mint').getAttribute('aria-checked')).toBe('true'));
    const reset = screen.getByRole('button', { name: 'Reset (for me)' }) as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    await waitFor(() => expect(tile('Sky').getAttribute('aria-checked')).toBe('true')); // falls back to the shared value
    expect(await written('a')).toBe('shared');
    expect(reset.disabled).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('Apply for both keeps my local override until the shared row is accepted (a refused Apply must not cost me the photo)', async () => {
    await store.save('a', { kind: 'photo', id: '', blur: 0, dim: 0, pattern: false }, new Uint8Array([1, 2, 3]));
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Your photo').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(tile('Sky'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    const l = await store.load('a');
    expect(l.source).toBe('local');
    expect(l.url).toBeTruthy();
    expect(l.pending).toBeTruthy();
    await applyBatch('a', [{ ...wrow(7, 'sky'), clientMsgId: l.pending!.cmid, senderUserId: 'me' }] as never); // stored: the shared value wins on my side too
    expect(await store.load('a')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
  });
  it('Apply for both when the shared value already equals the draft drops my override at once (no row will come)', async () => {
    await applyBatch('a', [wrow(3, 'sky')] as never);
    await store.save('a', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Mint').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(tile('Sky'));
    fireEvent.input(screen.getByLabelText('Blur'), { target: { value: '10' } });
    fireEvent.input(screen.getByLabelText('Dim'), { target: { value: '20' } });
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(enqueue).not.toHaveBeenCalled();
    expect((await store.load('a')).source).toBe('shared');
  });
  it('a slow Apply does not navigate if the user already left the screen', async () => {
    let release!: () => void;
    enqueue.mockImplementationOnce(() => new Promise<string>((r) => (release = () => r('cm1'))));
    render(<WallpaperPicker chatId="a" />);
    await ready();
    fireEvent.click(tile('Sky'));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    path.value = '/c/b'; // the user went elsewhere meanwhile
    release();
    await waitFor(async () => expect(await written('a')).toBe('pending'));
    await new Promise((x) => setTimeout(x, 50));
    expect(path.value).toBe('/c/b');
  });
  it('pattern toggle is only for built-in backgrounds', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    const box = screen.getByLabelText('Pattern') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    fireEvent.click(tile('Sky'));
    expect(box.disabled).toBe(false);
  });
});

describe('WallpaperLayer', () => {
  it('shows the effective background live (a peer change replaces my override) and only for its own chat', async () => {
    await store.save('a', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    const layer = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(layer.container.querySelector('.wp[data-wp="preset"]')).not.toBeNull());
    expect(layer.container.querySelector('.wp')!.getAttribute('aria-hidden')).toBe('true');
    const other = render(<WallpaperLayer chatId="b" />);
    await act(() => new Promise<void>((r) => setTimeout(r, 100)));
    expect(other.container.querySelector('.wp')).toBeNull();
    await act(() => applyBatch('a', [wrow(4, 'sand')] as never)); // the contact's change arrives
    await waitFor(() => expect(layer.container.querySelector('.wp-art')).not.toBeNull());
    expect((await store.load('a')).source).toBe('shared');
  });
  it('opening a chat with a partially loaded chat list deletes no wallpaper', async () => {
    await store.save('a', { kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true });
    await store.save('b', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    chats.value = [chat('a')];
    const r = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(r.container.querySelector('.wp')).not.toBeNull());
    await act(() => new Promise<void>((x) => setTimeout(x, 100)));
    expect((await new WallpaperStore(noopSealer, () => idb).load('b')).wp.id).toBe('mint');
  });
});
