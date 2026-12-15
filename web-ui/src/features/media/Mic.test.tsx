import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toasts } from '../../app/toast';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';

const sent = vi.hoisted(() => ({ voice: vi.fn(), vnote: vi.fn() }));
vi.mock('./sender', () => ({ sender: () => sent }));
vi.mock('../messages/reply', () => ({ takeReply: () => ({ extras: {}, restore: () => undefined }) }));

class Track {
  stopped = false;
  onended: (() => void) | null = null;
  constructor(public kind: string) {}
  stop() { this.stopped = true; }
  getSettings() { return { width: 480, height: 480 }; }
}
let streams: { tracks: Track[] }[] = [];
class Rec {
  static empty = false;
  static isTypeSupported = (t: string) => t.startsWith('video/webm') || t.startsWith('audio/webm');
  state = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_s: unknown, o: { mimeType?: string }) { this.mimeType = o.mimeType ?? ''; }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive'; // per spec the state flips now; the last data and `stop` arrive LATER
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(Rec.empty ? 0 : 500)]) });
      this.onstop?.();
    }, 0);
  }
}
const gum = vi.fn();
const allStopped = () => streams.length > 0 && streams.every((s) => s.tracks.every((t) => t.stopped));

import { Mic } from './Mic';
import { cameraPresent, recMode } from './recMode';

beforeEach(() => {
  vi.useFakeTimers();
  setDict(en, 'en');
  localStorage.clear();
  Rec.empty = false;
  recMode.value = 'mic'; // module state survives between tests
  cameraPresent.value = true;
  sent.voice.mockClear();
  sent.vnote.mockClear();
  toasts.value = [];
  streams = [];
  gum.mockReset();
  gum.mockImplementation(async (c: MediaStreamConstraints) => {
    const s = { tracks: [...(c.video ? [new Track('video')] : []), new Track('audio')], getTracks() { return this.tracks; }, getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); } };
    streams.push(s);
    return s as unknown as MediaStream;
  });
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum, enumerateDevices: async () => [{ kind: 'videoinput' }, { kind: 'audioinput' }], addEventListener() {}, removeEventListener() {} }, configurable: true });
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = Rec;
  Object.assign(URL, { createObjectURL: () => 'blob:t/1', revokeObjectURL: () => undefined });
  Object.assign(HTMLMediaElement.prototype, { play: () => Promise.resolve(), pause: () => undefined, load: () => undefined });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const btn = (c: Element) => c.querySelector('button.mic') as HTMLButtonElement;
const down = (b: HTMLElement, x = 100, y = 100) => fireEvent.pointerDown(b, { clientX: x, clientY: y, button: 0, pointerType: 'touch', pointerId: 1 });
const up = (b: HTMLElement) => fireEvent.pointerUp(b, { pointerType: 'touch', pointerId: 1 });
const move = (b: HTMLElement, x: number, y: number) => fireEvent.pointerMove(b, { clientX: x, clientY: y, pointerType: 'touch', pointerId: 1 });
const mount = async (id = 'c1') => {
  await import('./voiceCtl'); // the lazy chunk, loaded in real time before fake timers drive the gestures
  const r = render(<Mic chatId={id} />);
  await wait(300); // the idle preload of the chunk
  return r;
};
/** switch to the camera with a real tap */
const toCam = async (b: HTMLElement) => {
  down(b);
  await wait(50);
  up(b);
  await flush();
};

describe('mic button: tap switches, hold records', () => {
  it('a tap switches mic -> camera (label, remembered, one-time hint) and opens NO device; a second tap switches back', async () => {
    const { container } = await mount();
    const b = btn(container);
    expect(b.getAttribute('aria-label')).toBe('Voice message');
    await toCam(b);
    expect(gum).not.toHaveBeenCalled();
    expect(b.getAttribute('aria-label')).toBe('Video message');
    expect(localStorage.getItem('chat.rec.mode')).toBe('cam');
    expect(toasts.value.map((x) => x.text)).toEqual(['Hold to record video']);
    await toCam(b);
    expect(b.getAttribute('aria-label')).toBe('Voice message');
    await toCam(b);
    expect(toasts.value).toHaveLength(1); // the hint is never repeated
    expect(gum).not.toHaveBeenCalled();
    expect(container.querySelector('.rec')).toBeNull();
  });
  it('the device is opened only after 250 ms of holding, never earlier', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(249);
    expect(gum).not.toHaveBeenCalled();
    await wait(1);
    expect(gum).toHaveBeenCalledTimes(1);
    expect((gum.mock.calls[0]![0] as MediaStreamConstraints).video).toBeTruthy();
    await wait(0);
    expect(container.querySelector('.rec-vn')).not.toBeNull(); // the circle strip
    up(b);
    await wait(0);
  });
  it('moving 10 px or more before the hold means a drag: nothing opens, no mode switch', async () => {
    const { container } = await mount();
    const b = btn(container);
    down(b, 100, 100);
    move(b, 100, 112);
    await wait(400);
    up(b);
    await flush();
    expect(gum).not.toHaveBeenCalled();
    expect(b.getAttribute('aria-label')).toBe('Voice message');
  });
  it('camera hold records ~2 s and release sends a vnote with thumb-less fallback fields; every track is stopped', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(300);
    await wait(2000);
    up(b);
    await wait(10);
    expect(sent.vnote).toHaveBeenCalledTimes(1);
    const [chat, rec] = sent.vnote.mock.calls[0]!;
    expect(chat).toBe('c1');
    expect(rec).toMatchObject({ side: 480 });
    expect(rec.duration).toBeGreaterThan(1.5);
    expect(rec.mime).toMatch(/^video\/webm/);
    expect(sent.voice).not.toHaveBeenCalled();
    expect(allStopped()).toBe(true);
    expect(container.querySelector('.rec')).toBeNull();
  });
  it('mic mode keeps the old behaviour: hold records a voice message (audio only constraints)', async () => {
    const { container } = await mount();
    const b = btn(container);
    down(b);
    await wait(300);
    await wait(1500);
    up(b);
    await wait(10);
    expect((gum.mock.calls[0]![0] as MediaStreamConstraints).video).toBeUndefined();
    expect(sent.voice).toHaveBeenCalledTimes(1);
    expect(sent.vnote).not.toHaveBeenCalled();
    expect(allStopped()).toBe(true);
  });
  it('a press shorter than one second sends nothing and still releases the camera', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(400);
    up(b);
    await wait(10);
    expect(sent.vnote).not.toHaveBeenCalled();
    expect(allStopped()).toBe(true);
  });
  it('slide left cancels: nothing sent, camera released', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b, 200, 100);
    await wait(400);
    move(b, 100, 100);
    await wait(10);
    up(b);
    await wait(10);
    expect(allStopped()).toBe(true);
    expect(sent.vnote).not.toHaveBeenCalled();
    expect(container.querySelector('.rec')).toBeNull();
  });
  it('slide up locks; the 2 min limit opens review (tracks already stopped), Send then sends', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b, 100, 200);
    await wait(400);
    move(b, 100, 120);
    await wait(10);
    expect(container.querySelector('.rec.locked')).not.toBeNull();
    up(b);
    await wait(119_000);
    expect(container.querySelector('.rec.locked')).not.toBeNull();
    expect(allStopped()).toBe(false); // still recording
    await wait(1500);
    expect(allStopped()).toBe(true);
    expect(container.querySelector('.rec-dot.off')).not.toBeNull(); // review
    expect(container.querySelector('video[src]')).not.toBeNull(); // the finished video can be played back
    expect(sent.vnote).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector('.rec-send')!);
    await wait(10);
    expect(sent.vnote).toHaveBeenCalledTimes(1);
    expect(sent.vnote.mock.calls[0]![1].duration).toBe(120);
  });
  it('review: the trash button discards without sending', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b, 100, 200);
    await wait(400);
    move(b, 100, 120);
    await wait(1200);
    fireEvent.click(container.querySelector('.rec-trash')!);
    await wait(10);
    expect(sent.vnote).not.toHaveBeenCalled();
    expect(container.querySelector('.rec')).toBeNull();
    expect(allStopped()).toBe(true);
  });
  it('the camera is released when the composer unmounts mid-recording', async () => {
    const { container, unmount } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(500);
    expect(allStopped()).toBe(false);
    await act(async () => unmount());
    expect(allStopped()).toBe(true);
    await wait(100);
    expect(sent.vnote).not.toHaveBeenCalled();
  });
  it('the camera is released when the chat changes mid-recording', async () => {
    const { container, rerender } = await mount('c1');
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(500);
    rerender(<Mic chatId="c2" />);
    await wait(10);
    expect(allStopped()).toBe(true);
    expect(container.querySelector('.rec')).toBeNull();
  });
  it('page hidden mid-recording stops the tracks and keeps the take for review', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(1500);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(10);
    expect(allStopped()).toBe(true);
    expect(container.querySelector('.rec-dot.off')).not.toBeNull();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  it('page hidden while the camera is still starting drops the take: nothing is left open', async () => {
    let resolve!: (s: unknown) => void;
    gum.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    down(b);
    await wait(260);
    expect(gum).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    const s = { tracks: [new Track('video'), new Track('audio')], getTracks() { return this.tracks; }, getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); } };
    streams.push(s);
    resolve(s);
    await wait(10);
    expect(s.tracks.every((t) => t.stopped)).toBe(true); // a device that opened after the page went away is closed at once
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  it('permission denied: one clear line, the mode stays camera, nothing recording', async () => {
    gum.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    toasts.value = [];
    down(b);
    await wait(400);
    up(b);
    await wait(10);
    expect(toasts.value.map((x) => x.text)).toEqual(['Camera or microphone is off. Allow them in browser settings.']);
    expect(b.getAttribute('aria-label')).toBe('Video message');
    expect(container.querySelector('.rec')).toBeNull();
  });
  it('keyboard: Enter switches; a quick Space switches on release; Space held 250 ms starts a LOCKED recording', async () => {
    const { container } = await mount();
    const b = btn(container);
    fireEvent.keyDown(b, { key: 'Enter' });
    expect(b.getAttribute('aria-label')).toBe('Video message');
    fireEvent.keyDown(b, { key: ' ' });
    await wait(100);
    fireEvent.keyUp(b, { key: ' ' });
    await flush();
    expect(b.getAttribute('aria-label')).toBe('Voice message');
    expect(gum).not.toHaveBeenCalled();
    fireEvent.keyDown(b, { key: 'Enter' }); // camera again
    fireEvent.keyDown(b, { key: ' ' });
    await wait(300);
    expect(gum).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(b, { key: ' ' });
    await wait(50);
    expect(container.querySelector('.rec.locked')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.rec-send'));
  });
  it('only the pressing pointer counts: another finger or the right mouse button neither sends nor starts anything', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    fireEvent.pointerDown(b, { clientX: 1, clientY: 1, button: 2, pointerType: 'mouse', pointerId: 7 });
    await wait(400);
    expect(gum).not.toHaveBeenCalled(); // a right-click is not a press
    down(b);
    await wait(1500);
    fireEvent.pointerUp(b, { pointerType: 'touch', pointerId: 2 }); // a second finger lifts
    fireEvent.pointerCancel(b, { pointerType: 'touch', pointerId: 2 });
    fireEvent.pointerDown(b, { clientX: 1, clientY: 1, button: 0, pointerType: 'touch', pointerId: 2 });
    await wait(10);
    expect(sent.vnote).not.toHaveBeenCalled();
    expect(container.querySelector('.rec')).not.toBeNull();
    expect(allStopped()).toBe(false);
    up(b);
    await wait(10);
    expect(sent.vnote).toHaveBeenCalledTimes(1);
  });
  it('a new press while the previous take is still being finalised keeps its own recording state', async () => {
    const { container } = await mount();
    const b = btn(container);
    down(b);
    await wait(1500);
    up(b); // sends: the recorder still has to deliver its last data
    down(b); // immediately a new press
    await wait(300);
    expect(sent.voice).toHaveBeenCalledTimes(1);
    expect(gum).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.rec')).not.toBeNull(); // the trailing reset of the first send did not wipe the second recording
    up(b);
    await wait(2000);
  });
  it('hands-free button (screen reader / switch users): one activation records locked, no hold needed', async () => {
    const { container } = await mount();
    const hf = container.querySelector('.mic-hf') as HTMLButtonElement;
    expect(hf.getAttribute('aria-label')).toBe('Hands-free voice recording');
    fireEvent.click(hf);
    await wait(10);
    expect(gum).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.rec.locked')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.rec-send'));
    expect(hf.disabled).toBe(true);
    await wait(1500);
    fireEvent.click(container.querySelector('.rec-send')!);
    await wait(10);
    expect(sent.voice).toHaveBeenCalledTimes(1);
    expect(allStopped()).toBe(true);
    await toCam(btn(container));
    expect(container.querySelector('.mic-hf')!.getAttribute('aria-label')).toBe('Hands-free video recording');
  });
  it('a take that comes back empty never opens a review: one error line, discarded (limit and release paths)', async () => {
    const { container } = await mount();
    const b = btn(container);
    await toCam(b);
    Rec.empty = true;
    toasts.value = [];
    down(b, 100, 200);
    await wait(400);
    move(b, 100, 120); // lock
    up(b);
    await wait(120_500); // the 2 min limit ends it: the recorder delivers no data
    expect(toasts.value.map((x) => x.text)).toEqual(['Recording failed, try again']);
    expect(container.querySelector('.rec')).toBeNull(); // no review with nothing to send
    expect(allStopped()).toBe(true);
    // release path
    toasts.value = [];
    down(b);
    await wait(1500);
    up(b);
    await wait(10);
    expect(toasts.value.map((x) => x.text)).toEqual(['Recording failed, try again']);
    expect(sent.vnote).not.toHaveBeenCalled();
  });
});