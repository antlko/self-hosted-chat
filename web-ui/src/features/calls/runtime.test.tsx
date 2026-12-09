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

describe('ring notification (hidden page, D3/D4)', () => {
  const shown: { title: string; o: Record<string, unknown>; closed: boolean }[] = [];
  const setVisibility = (v: 'hidden' | 'visible'): void => void Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });

  beforeEach(() => {
    shown.length = 0;
    const reg = {
      showNotification: vi.fn(async (title: string, o: Record<string, unknown>) => {
        for (const n of shown) if (n.o.tag === o.tag) n.closed = true;
        shown.push({ title, o, closed: false });
      }),
      getNotifications: vi.fn(async (f?: { tag?: string }) =>
        shown.filter((n) => !n.closed && (!f?.tag || n.o.tag === f.tag)).map((n) => ({ data: n.o.data, close: () => void (n.closed = true) })),
      ),
    };
    Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: async () => reg }, configurable: true });
  });
  afterEach(() => {
    setVisibility('visible');
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('an incoming ring in a hidden page shows the generic call notification (same tag as the push) and closes it when the ring ends', async () => {
    await start();
    setVisibility('hidden');
    set({ phase: 'incoming', callId: 'n1', chatId: 'ch', peerUserId: 'p' });
    await waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0]!.title).toBe('Incoming call');
    expect(shown[0]!.o).toMatchObject({ tag: 'chat-c', requireInteraction: true, renotify: true });
    expect(JSON.stringify(shown[0]!.o)).not.toMatch(/"p"|ch"/); // no peer or chat ids in the notification
    set({ phase: 'ended', callId: 'n1', endReason: 'missed' });
    await waitFor(() => expect(shown[0]!.closed).toBe(true));
  });

  it('a visible, focused page shows no notification, but still closes a stale one when the ring ends', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await start();
    shown.push({ title: 'Incoming call', o: { tag: 'chat-c', data: { t: 'c', at: Date.now() } }, closed: false }); // left over from a push
    set({ phase: 'incoming', callId: 'n2', chatId: 'ch', peerUserId: 'p' });
    await new Promise((r) => setTimeout(r, 20));
    expect(shown).toHaveLength(1);
    set({ phase: 'ended', callId: 'n2', endReason: 'declined' });
    await waitFor(() => expect(shown[0]!.closed).toBe(true));
    focus.mockRestore();
  });

  it('a visible page that has lost the focus (another window, desktop) shows the notification too', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await start();
    set({ phase: 'incoming', callId: 'n3', chatId: 'ch', peerUserId: 'p' });
    await waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0]!.o).toMatchObject({ tag: 'chat-c' });
    focus.mockRestore();
  });
});
