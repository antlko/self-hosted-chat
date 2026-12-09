import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats } from '../../app/state';
import type { ChatSummary } from '../../engine';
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

configure({ asyncUtilTimeout: 5000 }); // the full suite runs many jsdom workers at once; waits stay condition-based
const noopSealer = { seal: async (_l: string, p: Uint8Array) => p, open: async (_l: string, b: Uint8Array) => b };
const chat = (id: string): ChatSummary => ({ chatId: id, kind: 'direct', state: 'active', name: null, title: id, role: 'admin', unread: 0, lastActivityTs: 1, lastMessage: null, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false }) as unknown as ChatSummary;
let store: WallpaperStore;
const tile = (name: RegExp | string) => screen.getByRole('radio', { name });
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 260)));

beforeEach(() => {
  setDict(en, 'en');
  chats.value = [chat('a'), chat('b')];
  store = new WallpaperStore(noopSealer, () => idb);
  holder.store = store;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() }));
});
let idb = new IDBFactory();
beforeEach(() => {
  idb = new IDBFactory();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WallpaperPicker', () => {
  it('radio tiles with localized labels; "no background" is selected by default; preview is aria-hidden', async () => {
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('No background (default)')).toHaveProperty('disabled', false));
    expect(screen.getAllByRole('radio')).toHaveLength(PRESETS.length + 1);
    expect(tile('No background (default)').getAttribute('aria-checked')).toBe('true');
    expect(tile('Sky').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('wp-preview').getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('radiogroup', { name: 'Backgrounds' })).toBeTruthy();
  });
  it('picking a preset updates the preview at once and persists for this chat only', async () => {
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky')).toHaveProperty('disabled', false));
    expect(screen.getByTestId('wp-preview').querySelector('.wp-art')).toBeNull();
    fireEvent.click(tile('Sky'));
    expect(tile('Sky').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('wp-preview').querySelector('.wp-art')).not.toBeNull();
    await flush();
    expect((await store.load('a')).wp).toMatchObject({ kind: 'preset', id: 'sky' });
    expect((await store.load('b')).wp.kind).toBe('none');
  });
  it('blur and dim change the preview live and are saved (debounced)', async () => {
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky')).toHaveProperty('disabled', false));
    fireEvent.click(tile('Sky'));
    fireEvent.input(screen.getByLabelText('Blur'), { target: { value: '50' } });
    fireEvent.input(screen.getByLabelText('Dim'), { target: { value: '30' } });
    const art = screen.getByTestId('wp-preview').querySelector<HTMLElement>('.wp-art')!;
    expect(art.style.filter).toBe('blur(7px)');
    expect(screen.getByTestId('wp-preview').querySelector<HTMLElement>('.wp-dim')!.style.opacity).toBe('0.3');
    await flush();
    expect((await store.load('a')).wp).toMatchObject({ blur: 50, dim: 30 });
  });
  it('unmount flushes a pending change; the chat layer then shows it; reset removes it', async () => {
    const r = render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Mint')).toHaveProperty('disabled', false));
    fireEvent.click(tile('Mint'));
    fireEvent.input(screen.getByLabelText('Dim'), { target: { value: '40' } });
    r.unmount(); // before the debounce fired
    await waitFor(async () => expect((await store.load('a')).wp.dim).toBe(40));
    const layer = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(layer.container.querySelector('.wp[data-wp="preset"]')).not.toBeNull());
    expect(layer.container.querySelector('.wp')!.getAttribute('aria-hidden')).toBe('true');
    const other = render(<WallpaperLayer chatId="b" />);
    await flush();
    expect(other.container.querySelector('.wp')).toBeNull();
    layer.unmount();
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Mint').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await waitFor(async () => expect((await store.load('a')).wp.kind).toBe('none'));
  });
  it('opening a chat with a partially loaded chat list deletes no wallpaper', async () => {
    await store.save('a', { kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true });
    await store.save('b', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    chats.value = [chat('a')]; // cold start: only one summary has arrived
    const r = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(r.container.querySelector('.wp')).not.toBeNull());
    await flush();
    expect((await new WallpaperStore(noopSealer, () => idb).load('b')).wp.id).toBe('mint');
  });
  it('a photo from the device is processed, previewed and saved; failures say why', async () => {
    const { processPhoto } = await import('./image');
    const { AvatarError } = await import('../profile/avatarImage');
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky')).toHaveProperty('disabled', false));
    const input = screen.getByTestId('wp-file') as HTMLInputElement;
    vi.mocked(processPhoto).mockRejectedValueOnce(new AvatarError('not-image'));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('That file is not a picture we can use.'));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(tile('Your photo').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByRole('status').textContent).toBe('');
    await waitFor(async () => expect((await store.load('a')).wp.kind).toBe('photo'));
    expect((await store.load('b')).wp.kind).toBe('none');
  });
  it('pattern toggle is only for built-in backgrounds', async () => {
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Sky')).toHaveProperty('disabled', false));
    const box = screen.getByLabelText('Pattern') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    fireEvent.click(tile('Sky'));
    expect(box.disabled).toBe(false);
    fireEvent.click(box);
    await flush();
    expect((await store.load('a')).wp.pattern).toBe(false);
  });
});
