import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';

// The recorder chunk (voiceCtl) is lazy. A press that starts and ends while it is still loading must never open a device afterwards.
vi.mock('./sender', () => ({ sender: () => ({ voice: vi.fn(), vnote: vi.fn() }) }));
vi.mock('../messages/reply', () => ({ takeReply: () => ({ extras: {}, restore: () => undefined }) }));

const realSetTimeout = globalThis.setTimeout; // fake timers drive the gestures, the chunk loads in real time
const gum = vi.fn();
let gate!: () => void;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  setDict(en, 'en');
  localStorage.clear();
  gum.mockReset();
  gum.mockImplementation(async () => ({ getTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum, enumerateDevices: async () => [{ kind: 'videoinput' }], addEventListener() {}, removeEventListener() {} }, configurable: true });
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = class { static isTypeSupported = () => true };
  const opened = new Promise<void>((r) => (gate = r));
  vi.doMock('./voiceCtl', async (orig) => {
    await opened; // the chunk "arrives" only when the test says so
    return await orig();
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.doUnmock('./voiceCtl');
});

/** opens the gate and waits (real time) until the chunk has really been imported */
const arrive = async () => {
  gate();
  await act(async () => { await new Promise((r) => realSetTimeout(r, 150)); });
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async () => {
  const { Mic } = await import('./Mic');
  const r = render(<Mic chatId="c1" />);
  const b = r.container.querySelector('button.mic') as HTMLButtonElement;
  return { ...r, b };
};
const ptr = { pointerType: 'touch', pointerId: 1, button: 0 } as const;

describe('a press that is over before the lazy recorder chunk arrives', () => {
  it('press + release before the chunk resolves never opens a device', async () => {
    const { b } = await mount();
    fireEvent.pointerDown(b, { ...ptr, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(b, ptr);
    await arrive();
    await wait(1000);
    expect(gum).not.toHaveBeenCalled(); // used to: the late "down" armed the 250 ms timer and the camera opened with nobody holding
  });
  it('a pointer cancel before the chunk resolves is also an end of the press', async () => {
    const { b } = await mount();
    fireEvent.pointerDown(b, { ...ptr, clientX: 5, clientY: 5 });
    fireEvent.pointerCancel(b, ptr);
    await arrive();
    await wait(1000);
    expect(gum).not.toHaveBeenCalled();
  });
  it('unmount during the chunk load creates no controller and opens nothing', async () => {
    const { b, unmount } = await mount();
    fireEvent.pointerDown(b, { ...ptr, clientX: 5, clientY: 5 });
    await act(async () => unmount());
    await arrive();
    await wait(1000);
    expect(gum).not.toHaveBeenCalled();
  });
  it('control: a press that is still on when the chunk arrives does record after 250 ms', async () => {
    const { b } = await mount();
    fireEvent.pointerDown(b, { ...ptr, clientX: 5, clientY: 5 });
    await arrive();
    await wait(100);
    expect(gum).not.toHaveBeenCalled();
    await wait(200);
    expect(gum).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(b, ptr);
    await wait(50);
  });
  it('hands-free click, then the chat changes before the chunk arrives: nothing starts', async () => {
    const { Mic } = await import('./Mic');
    const { container, rerender } = render(<Mic chatId="c1" />);
    fireEvent.click(container.querySelector('.mic-hf')!);
    rerender(<Mic chatId="c2" />);
    await arrive();
    await wait(500);
    expect(gum).not.toHaveBeenCalled();
  });
});