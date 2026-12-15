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
vi.mock('./image', () => ({ processPhoto: vi.fn(async () => (await import('./jpeg.testutil')).fakeJpeg(800, 600)) }));

import { WallpaperPicker } from './Picker';
import { WallpaperLayer } from './Layer';
import { MeshPlayer } from './mesh';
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
    const grids = [screen.getByRole('radiogroup', { name: 'Backgrounds' }), screen.getByRole('radiogroup', { name: 'Animated' })];
    expect(grids.flatMap((g) => [...g.querySelectorAll('[role=radio]')])).toHaveLength(PRESETS.length + 1); // + none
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
  const pickPhoto = async (): Promise<void> => {
    const input = screen.getByTestId('wp-file') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(tile('Your photo').getAttribute('aria-checked')).toBe('true'));
  };
  /** A request that never answers, but rejects when aborted (also when it already was, like a real fetch). */
  const hang = (signal?: AbortSignal | null): Promise<Response> =>
    new Promise<Response>((_r, rej) => {
      const stop = (): void => rej(new DOMException('aborted', 'AbortError'));
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop);
    });
  const net = (o: { post?: (signal?: AbortSignal | null) => Promise<Response> } = {}) => {
    const posts: string[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(url);
        order.push('post');
        return o.post ? o.post(init.signal) : new Response('{}', { status: 200 });
      }
      if (/\/state$/.test(url)) return new Response('{}', { status: 404 });
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', f);
    return { posts, f };
  };
  let order: string[];
  beforeEach(() => {
    order = [];
    enqueue.mockImplementation(async () => (order.push('enqueue'), 'cm1'));
  });

  it('choosing a preset after a photo starts from a clean gradient: no blur, no dim, pattern on', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    await pickPhoto();
    fireEvent.input(screen.getAllByRole('slider')[0]!, { target: { value: '60' } });
    fireEvent.click(tile('Sky'));
    const [blur, dim] = screen.getAllByRole('slider') as HTMLInputElement[];
    expect(blur!.value).toBe('0');
    expect(dim!.value).toBe('0');
    expect((screen.getByRole('checkbox', { name: /pattern/i }) as HTMLInputElement).checked).toBe(true);
  });
  it('a photo can be sent for both in a direct chat: the switch stays available, the hint explains it, Apply uploads FIRST and then queues the message once', async () => {
    const { processPhoto } = await import('./image');
    const { AvatarError } = await import('../profile/avatarImage');
    const n = net();
    render(<WallpaperPicker chatId="a" />);
    await ready();
    const input = screen.getByTestId('wp-file') as HTMLInputElement;
    vi.mocked(processPhoto).mockRejectedValueOnce(new AvatarError('not-image'));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('That file is not a picture we can use.'));
    await pickPhoto();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(both().checked).toBe(true);
    expect(both().disabled).toBe(false);
    expect(screen.getByTestId('wp-hint').textContent).toMatch(/made smaller and sent once/);
    expect(await written('a')).toBe('none'); // draft only
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(n.posts.length).toBeGreaterThan(0);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(order[0]).toBe('post');
    expect(order.at(-1)).toBe('enqueue'); // the message only after the last upload request
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ t: 'wallpaper', kind: 'photo', mime: 'image/jpeg', w: 800, h: 600 });
    expect(await store.load('a')).toMatchObject({ source: 'pending', wp: { kind: 'photo' } });
    expect((await store.load('b')).wp.kind).toBe('none');
  });
  it('Apply is disabled and progress with Cancel is shown while the photo is sent; Cancel sends nothing and changes nothing', async () => {
    net({ post: hang });
    render(<WallpaperPicker chatId="a" />);
    await ready();
    await pickPhoto();
    fireEvent.click(applyBtn());
    await waitFor(() => expect(screen.getByTestId('wp-sending').textContent).toMatch(/Sending… \d+%/));
    expect(applyBtn().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('wp-sending')).toBeNull());
    expect(enqueue).not.toHaveBeenCalled();
    expect(path.value).toBe('/c/a/background');
    expect(applyBtn().disabled).toBe(false);
    expect(await written('a')).toBe('none');
    expect(screen.getByRole('status').textContent).toBe(''); // a cancel is not an error
  });
  it('a failed upload shows a clear error, sends nothing, changes nothing, and Apply works again (retry)', async () => {
    let fail = true;
    net({ post: async () => new Response('{"error":"insufficient_storage"}', { status: fail ? 507 : 200 }) });
    render(<WallpaperPicker chatId="a" />);
    await ready();
    await pickPhoto();
    fireEvent.click(applyBtn());
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Could not send the photo/));
    expect(enqueue).not.toHaveBeenCalled();
    expect(path.value).toBe('/c/a/background');
    expect(await written('a')).toBe('none');
    expect(applyBtn().disabled).toBe(false);
    fail = false;
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
  it('leaving the screen while the photo is uploading cancels the upload: nothing is sent', async () => {
    const n = net({ post: hang });
    const r = render(<WallpaperPicker chatId="a" />);
    await ready();
    await pickPhoto();
    fireEvent.click(applyBtn());
    await waitFor(() => expect(n.posts.length).toBe(1));
    r.unmount();
    await new Promise((x) => setTimeout(x, 50));
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('with "For both" off a photo is saved for this device only: no upload, no message', async () => {
    const n = net();
    render(<WallpaperPicker chatId="a" />);
    await ready();
    await pickPhoto();
    fireEvent.click(both());
    expect(screen.getByTestId('wp-hint').textContent).toBe('Only on this device');
    fireEvent.click(applyBtn());
    await waitFor(() => expect(path.value).toBe('/c/a/info'));
    expect(n.f).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(await store.load('a')).toMatchObject({ source: 'local', wp: { kind: 'photo' } });
  });
  it('in a group the photo stays local-only with the old hint: no switch, no upload, no message', async () => {
    const n = net();
    render(<WallpaperPicker chatId="g" />);
    await ready();
    expect(screen.queryByRole('switch')).toBeNull();
    await pickPhoto();
    expect(screen.getByTestId('wp-hint').textContent).toBe('Photos are only shown to you.');
    fireEvent.click(applyBtn());
    await waitFor(async () => expect(await written('g')).toBe('local'));
    expect(n.f).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('an existing local photo is sent for both with the switch on (bytes come from the store, nothing is re-chosen)', async () => {
    const jpeg = (await import('./jpeg.testutil')).fakeJpeg(640, 480);
    await store.save('a', { kind: 'photo', id: '', blur: 0, dim: 0, pattern: false }, jpeg);
    const n = net();
    render(<WallpaperPicker chatId="a" />);
    await waitFor(() => expect(tile('Your photo').getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(applyBtn().disabled).toBe(false));
    fireEvent.click(applyBtn());
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(n.posts.length).toBeGreaterThan(0);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ kind: 'photo', w: 640, h: 480, size: jpeg.length });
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

describe('Animate background (local switch)', () => {
  afterEach(() => localStorage.removeItem('wp-animate'));
  it('defaults on, is saved on this device only, and changes neither the draft nor the Apply button nor any message', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    const box = screen.getByRole('checkbox', { name: 'Animate background' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(box.checked).toBe(false);
    expect(localStorage.getItem('wp-animate')).toBe('0');
    expect(applyBtn().disabled).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
    fireEvent.click(box);
    expect(localStorage.getItem('wp-animate')).toBe('1');
  });
  it('under the system reduce-motion setting the box is unchecked but clickable, a hint shows, and clicking turns animation on', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion'), addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      render(<WallpaperPicker chatId="a" />);
      await ready();
      const box = screen.getByRole('checkbox', { name: 'Animate background' }) as HTMLInputElement;
      expect(box.disabled).toBe(false);
      expect(box.checked).toBe(false);
      expect(screen.getByTestId('wp-animate-hint').textContent).toContain('less motion');
      fireEvent.click(box);
      expect(localStorage.getItem('wp-animate')).toBe('1');
      expect(box.checked).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('the grids hold the 20 still presets + none and the 8 animated ones, each tile named, thumbnails drawn once as mesh canvases', async () => {
    render(<WallpaperPicker chatId="a" />);
    await ready();
    expect(screen.getByRole('radiogroup', { name: 'Backgrounds' }).querySelectorAll('[role=radio]')).toHaveLength(21);
    expect(screen.getByTestId('wp-fx-grid').querySelectorAll('[role=radio]')).toHaveLength(8);
    for (const n of ['Lagoon', 'Sunset', 'Lavender', 'Citrus', 'Night', 'Rose', 'Emerald', 'Cosmos']) expect(tile(n)).toBeTruthy();
    expect(document.querySelectorAll('.wp-grid canvas.wp-mesh:not(.wp-base)')).toHaveLength(28);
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
  it('shows a shared photo from the on-device cache (no network), and the previous preset until it is there', async () => {
    const { fakeJpeg, refOf } = await import('./jpeg.testutil');
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const pw = { kind: 'photo' as const, id: '', blur: 0, dim: 0, pattern: false };
    const mintWp = { kind: 'preset' as const, id: 'mint', blur: 0, dim: 0, pattern: true };
    await store.updateShared('a', (h) => ({ h: { ...h, wp: pw, ref: refOf(), seq: 4, prev: mintWp } }));
    const layer = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(layer.container.querySelector('.wp[data-wp="preset"]')).not.toBeNull()); // not downloaded yet: the previous background
    await store.updateShared('a', (h) => ({ h, photo: { mediaId: refOf().mediaId, bytes: fakeJpeg() } }));
    await waitFor(() => expect(layer.container.querySelector('.wp[data-wp="photo"] .wp-art')).not.toBeNull());
    expect(f).not.toHaveBeenCalled();
  });
  it('a changed background fades in over the previous one, which is then dropped', async () => {
    await store.save('a', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    const layer = render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(layer.container.querySelectorAll('.wp-slot')).toHaveLength(1));
    expect(layer.container.querySelector('.wp-in')).toBeNull(); // the first art does not fade
    await act(() => applyBatch('a', [wrow(4, 'sand')] as never));
    await waitFor(() => expect(layer.container.querySelectorAll('.wp-slot')).toHaveLength(2));
    const slots = layer.container.querySelectorAll('.wp-slot');
    expect(slots[0]!.classList.contains('wp-in')).toBe(false);
    expect(slots[1]!.classList.contains('wp-in') && slots[1]!.classList.contains('rm-fade')).toBe(true);
    await waitFor(() => expect(layer.container.querySelectorAll('.wp-slot')).toHaveLength(1)); // fallback timer (no animationend in jsdom)
    expect(layer.container.querySelector('.wp-slot')!.classList.contains('wp-in')).toBe(true);
  });
  it('an id this app does not know shows the default background (nothing drawn), and the next known one appears', async () => {
    await store.save('a', { kind: 'preset', id: 'from-the-future', blur: 0, dim: 0, pattern: true });
    const layer = render(<WallpaperLayer chatId="a" />);
    await act(() => new Promise<void>((r) => setTimeout(r, 100)));
    expect(layer.container.querySelector('.wp')).toBeNull();
    await act(() => applyBatch('a', [wrow(4, 'night')] as never));
    await waitFor(() => expect(layer.container.querySelector('.wp .wp-art[data-k="preset"]')).not.toBeNull());
  });
  it('a message in this chat shifts the colour points once; another chat, a wallpaper row and the switch (off) do not', async () => {
    let handler: (t: string, p: unknown) => void = () => undefined;
    setEngineForTests({ subscribe: (h: typeof handler) => ((handler = h), () => undefined) } as unknown as Engine);
    const shift = vi.spyOn(MeshPlayer.prototype, 'shift').mockImplementation(() => undefined);
    await store.save('a', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    render(<WallpaperLayer chatId="a" />);
    await waitFor(() => expect(document.querySelector('.wp-art')).not.toBeNull());
    const msg = (chatId: string, kind: string) => act(() => handler('stored', { chatId, messages: [{ kind }] }));
    await msg('a', 'text');
    await waitFor(() => expect(shift).toHaveBeenCalledTimes(1));
    await msg('b', 'text');
    await msg('a', 'wallpaper');
    localStorage.setItem('wp-animate', '0');
    await msg('a', 'text');
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    expect(shift).toHaveBeenCalledTimes(1);
    localStorage.removeItem('wp-animate');
    shift.mockRestore();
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
