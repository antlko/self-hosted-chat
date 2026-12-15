import { cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { mediaCache } from '../../media/cache';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../media/save', () => ({ saveBlob: save }));
vi.mock('./net', () => ({ fetchMediaBlob: async () => new Blob(['v']), limited: <T,>(f: () => Promise<T>) => f() }));

import { VnoteBubble } from './VnoteBubble';

const msg = (mediaId: string, mime = 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'): MessageView =>
  ({ key: mediaId, kind: 'vnote', body: { t: 'vnote', mediaId, mime, duration: 12.4, side: 480, size: 1, key: 'k', noncePrefix: 'n', ctSha256: 'c', thumb: 'AAAA' } }) as unknown as MessageView;

let canPlay = 'maybe';
const played: HTMLMediaElement[] = [];
beforeEach(() => {
  setDict(en, 'en');
  let n = 0;
  Object.assign(URL, { createObjectURL: () => `blob:t/${++n}`, revokeObjectURL: () => undefined });
  Object.assign(HTMLMediaElement.prototype, {
    pause(this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { value: true, configurable: true });
      this.dispatchEvent(new Event('pause'));
    },
    play(this: HTMLMediaElement) {
      played.push(this);
      Object.defineProperty(this, 'paused', { value: false, configurable: true });
      this.dispatchEvent(new Event('play'));
      return Promise.resolve();
    },
    load: () => undefined,
    canPlayType: () => canPlay,
  });
  canPlay = 'maybe';
  played.length = 0;
});
afterEach(() => {
  cleanup();
  mediaCache.clear();
  vi.restoreAllMocks();
});

describe('round video bubble', () => {
  it('shows the thumb and duration, does NOT autoplay, loads and plays with sound on tap', async () => {
    const { container, getByRole } = render(<VnoteBubble msg={msg('m1')} />);
    expect(container.querySelector('.vn-thumb')).not.toBeNull();
    expect(container.querySelector('.vn-dur')?.textContent).toBe('0:12');
    const v = container.querySelector('video') as HTMLVideoElement;
    expect(v.muted).toBe(false);
    expect(v.autoplay).toBe(false);
    expect(played).toHaveLength(0);
    fireEvent.click(getByRole('button', { name: 'Play video message' }));
    await waitFor(() => expect(played).toEqual([v]));
    expect(v.getAttribute('src')).toBe('blob:t/1');
    await waitFor(() => expect(getByRole('button', { name: 'Pause video message' })).toBeTruthy());
    fireEvent.click(getByRole('button', { name: 'Pause video message' }));
    await waitFor(() => expect(getByRole('button', { name: 'Play video message' })).toBeTruthy());
  });
  it('starting another round video pauses the first one', async () => {
    const a = render(<VnoteBubble msg={msg('a')} />);
    const b = render(<VnoteBubble msg={msg('b')} />, { container: document.body.appendChild(document.createElement('div')) });
    const [pa, pb] = [a.container, b.container];
    fireEvent.click(pa.querySelector('.vn-btn')!);
    await waitFor(() => expect(played).toHaveLength(1));
    const pause = vi.spyOn(a.container.querySelector('video')!, 'pause');
    fireEvent.click(pb.querySelector('.vn-btn')!);
    await waitFor(() => expect(played).toHaveLength(2));
    expect(pause).toHaveBeenCalled();
  });
  it('a codec the browser cannot play offers Save instead of a dead play button', async () => {
    canPlay = '';
    const { getByRole, container } = render(<VnoteBubble msg={msg('m3', 'video/webm;codecs=vp8,opus')} />);
    expect(container.querySelector('.vn-dur')?.textContent).toBe("Can't play here");
    fireEvent.click(getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![1]).toBe('Video message.webm');
    expect(played).toHaveLength(0);
  });
  it('a malformed body shows the neutral line, not a broken player', () => {
    const { container } = render(<VnoteBubble msg={{ key: 'x', kind: 'vnote', body: null } as unknown as MessageView} />);
    expect(container.textContent).toContain('Not supported yet');
  });
  it('no thumb: an accent placeholder, never a bare disc; nothing is fetched before a tap', () => {
    const m = msg('p0');
    (m.body as { thumb?: string }).thumb = undefined;
    const { container } = render(<VnoteBubble msg={m} />);
    expect(container.querySelector('.vn-thumb')).toBeNull();
    expect(container.querySelector('.vn-ph')).not.toBeNull();
    expect(container.querySelector('video')!.getAttribute('src')).toBeNull();
  });
  it('an already cached video becomes its own poster: seek, then the video covers the thumb', async () => {
    mediaCache.put('p1', new Blob(['v']));
    const { container } = render(<VnoteBubble msg={msg('p1')} />);
    const v = container.querySelector('video') as HTMLVideoElement;
    expect(v.getAttribute('src')).toBeTruthy();
    expect(v.preload).toBe('metadata');
    Object.defineProperty(v, 'duration', { value: 0.9, configurable: true });
    v.dispatchEvent(new Event('loadedmetadata'));
    expect(v.currentTime).toBeCloseTo(0.3);
    v.dispatchEvent(new Event('loadeddata')); // the t=0 frame must not cover the thumb
    expect(v.classList.contains('on')).toBe(false);
    v.dispatchEvent(new Event('seeked'));
    await waitFor(() => expect(v.classList.contains('on')).toBe(true));
  });
  it('a black thumb is replaced by the placeholder; a dim one is lifted; a poster seek does not move the ring or the time', async () => {
    let px = 0;
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage: () => undefined,
      getImageData: () => ({ data: new Uint8ClampedArray(256).fill(px).map((v, i) => (i % 4 === 3 ? 255 : v)) }),
    })) as never);
    px = 0;
    const black = render(<VnoteBubble msg={msg('k0')} />);
    fireEvent.load(black.container.querySelector('.vn-thumb')!);
    await waitFor(() => expect(black.container.querySelector('.vn-ph')).not.toBeNull());
    expect(black.container.querySelector('.vn-thumb')).toBeNull();
    px = 20;
    const dim = render(<VnoteBubble msg={msg('k1')} />, { container: document.body.appendChild(document.createElement('div')) });
    fireEvent.load(dim.container.querySelector('.vn-thumb')!);
    await waitFor(() => expect(dim.container.querySelector('.vn-thumb.dim')).not.toBeNull());
    getContext.mockRestore();
    mediaCache.put('k2', new Blob(['v']));
    const seek = render(<VnoteBubble msg={msg('k2')} />, { container: document.body.appendChild(document.createElement('div')) });
    const v = seek.container.querySelector('video') as HTMLVideoElement;
    Object.defineProperty(v, 'duration', { value: 12.4, configurable: true });
    Object.defineProperty(v, 'currentTime', { value: 0.4, configurable: true, writable: true });
    v.dispatchEvent(new Event('timeupdate'));
    expect(seek.container.querySelector('.vn-dur')?.textContent).toBe('0:12');
    expect((seek.container.querySelector('.vn-ring-fg') as HTMLElement).style.opacity).toBe('0');
  });
  it('an uncached video sets no src (no network before the tap)', () => {
    const { container } = render(<VnoteBubble msg={msg('p2')} />);
    expect(container.querySelector('video')!.getAttribute('src')).toBeNull();
  });
  it('the ring follows currentTime every animation frame while playing, straight on the SVG, and stops on pause', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    mediaCache.put('r1', new Blob(['v']));
    const { container, getByRole } = render(<VnoteBubble msg={msg('r1')} />);
    const v = container.querySelector('video') as HTMLVideoElement;
    Object.defineProperty(v, 'duration', { value: 10, configurable: true });
    Object.defineProperty(v, 'currentTime', { value: 0, configurable: true, writable: true });
    fireEvent.click(getByRole('button', { name: 'Play video message' }));
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    const c = container.querySelector('.vn-ring-fg') as SVGCircleElement;
    const circ = 2 * Math.PI * 98;
    v.currentTime = 2.5;
    frames.splice(0).forEach((f) => f(0));
    expect(Number(c.getAttribute('stroke-dashoffset'))).toBeCloseTo(circ * 0.75, 3);
    expect(c.style.opacity).toBe('1');
    v.currentTime = 5;
    frames.splice(0).forEach((f) => f(16));
    expect(Number(c.getAttribute('stroke-dashoffset'))).toBeCloseTo(circ * 0.5, 3);
    fireEvent.click(getByRole('button', { name: 'Pause video message' })); // paused: the loop must not queue another frame
    await waitFor(() => expect(getByRole('button', { name: 'Play video message' })).toBeTruthy());
    frames.splice(0).forEach((f) => f(32));
    expect(frames).toHaveLength(0);
  });
});
