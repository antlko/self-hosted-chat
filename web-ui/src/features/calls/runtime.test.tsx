import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE, type CallState } from '../../calls/types';

const h = vi.hoisted(() => ({
  state: null as unknown as { value: CallState; peek: () => CallState },
  mgr: {
    state: null as unknown as CallState,
    decline: vi.fn(),
    accept: vi.fn(),
    hangup: vi.fn(),
    dismiss: vi.fn(),
    networkChanged: vi.fn(),
    startCall: vi.fn(),
    setMuted: vi.fn(),
    setCameraOff: vi.fn(),
    flipCamera: vi.fn(),
  },
}));
vi.mock('./core', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { IDLE: idle } = await import('../../calls/types');
  h.state = sig({ ...idle });
  return { callState: h.state, manager: () => h.mgr, resetManager: () => undefined };
});
vi.mock('../../app/state', () => ({ engine: {}, chats: { value: [] } }));
vi.mock('./wakelock', () => ({ keepAwake: vi.fn() }));
vi.mock('./ringtone', () => ({ startTone: vi.fn(), stopTone: vi.fn(), unlock: vi.fn() }));
vi.mock('./audio', async (orig) => {
  const real = await orig<typeof import('./audio')>();
  return { ...real, attachRemote: vi.fn(), releaseAudio: vi.fn() };
});

import { CallBanner, callBanner } from './banner';
import { attachRemote, releaseAudio } from './audio';
import { screenOff } from './screenoff';
import { initOverlays, overlays } from '../../ui/overlays';
import { setDict } from '../../i18n';

const set = (p: Partial<CallState>): void => {
  h.mgr.state = { ...IDLE, ...p };
  h.state.value = h.mgr.state;
};
const live = { phase: 'active', callId: 'c1', chatId: 'ch', peerUserId: 'p', startedAt: Date.now() - 5000 } as const;
const callLayer = (): boolean => overlays.value.some((o) => o.id === 'call');

beforeEach(async () => {
  setDict({});
  vi.clearAllMocks();
  await import('./runtime'); // module under test; wires lazily on first call
  initOverlays();
});
afterEach(async () => {
  set({});
  await waitFor(() => expect(callLayer()).toBe(false));
  screenOff.value = false;
});

async function start(): Promise<void> {
  const rt = await import('./runtime');
  await rt.startCall('ch', 'p', false); // wires the effect; manager is the fake
}

describe('minimizing a call', () => {
  it('opens the call screen once; back minimizes WITHOUT hanging up and shows the banner; the banner reopens it', async () => {
    await start();
    set(live);
    expect(callLayer()).toBe(true);
    expect(callBanner.value).toBeNull();
    history.back();
    await waitFor(() => expect(callLayer()).toBe(false));
    expect(h.mgr.hangup).not.toHaveBeenCalled();
    expect(h.mgr.decline).not.toHaveBeenCalled();
    expect(callBanner.value?.kind).toBe('live');
    // later state changes do not pop the screen open again
    set({ ...live, muted: true });
    expect(callLayer()).toBe(false);
    const r = render(<CallBanner />);
    expect(screen.getByRole('button').textContent).toMatch(/^Call in progress · 0:0[5-9]$/);
    fireEvent.click(screen.getByRole('button'));
    expect(callLayer()).toBe(true);
    expect(callBanner.value).toBeNull();
    r.unmount();
  });

  it('Escape minimizes as well', async () => {
    await start();
    set(live);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(callLayer()).toBe(false));
    expect(h.mgr.hangup).not.toHaveBeenCalled();
    expect(callBanner.value).not.toBeNull();
  });

  it('an incoming call keeps ringing when minimized (no decline) and the banner says so', async () => {
    await start();
    set({ phase: 'incoming', callId: 'c2', chatId: 'ch', peerUserId: 'p' });
    expect(callLayer()).toBe(true);
    history.back();
    await waitFor(() => expect(callLayer()).toBe(false));
    expect(h.mgr.decline).not.toHaveBeenCalled();
    expect(callBanner.value?.kind).toBe('incoming');
    const r = render(<CallBanner />);
    expect(screen.getByRole('button').textContent).toBe('Incoming call');
    r.unmount();
  });

  it('reconnecting and calling show their own text; the banner goes when the call ends', async () => {
    await start();
    set({ ...live, phase: 'reconnecting' });
    history.back();
    await waitFor(() => expect(callBanner.value?.kind).toBe('reconnecting'));
    set({ ...live, phase: 'ended', endReason: 'hangup' });
    expect(callBanner.value).toBeNull();
    set({});
    expect(callBanner.value).toBeNull();
    expect(callLayer()).toBe(false);
  });

  it('while the black screen-off layer is up a stray back press brings the call screen back instead of minimizing', async () => {
    await start();
    set({ ...live });
    screenOff.value = true;
    history.back();
    await waitFor(() => expect(callLayer()).toBe(true));
    expect(callBanner.value).toBeNull();
    expect(h.mgr.hangup).not.toHaveBeenCalled();
  });

  it('only the call ending closes the screen for good: idle removes the layer and the banner, audio is released', async () => {
    await start();
    set(live);
    expect(callLayer()).toBe(true);
    set({});
    await waitFor(() => expect(callLayer()).toBe(false));
    expect(callBanner.value).toBeNull();
    expect(releaseAudio).toHaveBeenCalled();
    expect(screenOff.value).toBe(false);
  });

  it('remote audio is attached to the runtime-owned element, not to the screen', async () => {
    await start();
    const remote = {} as MediaStream;
    set({ ...live, remoteStream: remote });
    expect(attachRemote).toHaveBeenCalledWith(remote);
    history.back();
    await waitFor(() => expect(callLayer()).toBe(false));
    expect(releaseAudio).not.toHaveBeenCalled(); // minimizing never touches the sound
  });
});
