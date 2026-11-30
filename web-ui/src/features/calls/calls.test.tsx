import { fireEvent, render, screen } from '@testing-library/preact';
import { act } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE, type CallState } from '../../calls/types';
import type { ChatSummary, MessageView } from '../../engine';

const h = vi.hoisted(() => ({
  state: null as unknown as { value: CallState },
  mgr: { decline: vi.fn(), accept: vi.fn(), hangup: vi.fn(), setMuted: vi.fn(), setCameraOff: vi.fn(), flipCamera: vi.fn() },
  startCall: vi.fn(),
}));
vi.mock('./core', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { IDLE: idle } = await import('../../calls/types');
  h.state = sig({ ...idle });
  return { callState: h.state, manager: () => h.mgr };
});
vi.mock('./loader', () => ({ startCall: h.startCall }));

import { callsAvailable, directOnly, inCall } from './host';
import { CallButtons } from './CallButtons';
import { CallBubble } from './CallBubble';
import { CallScreen } from './CallScreen';
import { DirectToggle } from './DirectToggle';
import { iceMode } from '../../calls/rtc';
import { recordOutcome, resetLogCache } from './log';
import { setDict } from '../../i18n';
import { loud } from './audio';
import { HOLD_MS, IDLE_MS, screenOff } from './screenoff';

const chat = (over: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    chatId: 'c1',
    kind: 'direct',
    state: 'active',
    blockedBy: [],
    members: [
      { userId: 'me', self: true, left: false },
      { userId: 'peer', self: false, left: false, name: 'Anna' },
    ],
    title: 'Anna',
    ...over,
  }) as unknown as ChatSummary;

const st = (p: Partial<CallState>): void => {
  h.state.value = { ...IDLE, ...p };
};

beforeEach(() => {
  setDict({});
  callsAvailable.value = true;
  inCall.value = false;
  directOnly.value = false;
  h.startCall.mockClear();
  Object.values(h.mgr).forEach((f) => f.mockClear());
  st({});
  localStorage.clear();
  resetLogCache();
});

describe('call buttons', () => {
  it('start an audio or a video call in a direct chat', () => {
    render(<CallButtons chat={chat()} />);
    fireEvent.click(screen.getByLabelText('Voice call'));
    expect(h.startCall).toHaveBeenLastCalledWith('c1', 'peer', false);
    fireEvent.click(screen.getByLabelText('Video call'));
    expect(h.startCall).toHaveBeenLastCalledWith('c1', 'peer', true);
  });
  it('render nothing in groups, closed chats, blocked chats, without calls support or with a call running', () => {
    for (const c of [chat({ kind: 'group' }), chat({ state: 'left' }), chat({ blockedBy: ['peer'] })]) {
      const { container, unmount } = render(<CallButtons chat={c} />);
      expect(container.querySelector('button')).toBeNull();
      unmount();
    }
    callsAvailable.value = false;
    const a = render(<CallButtons chat={chat()} />);
    expect(a.container.querySelector('button')).toBeNull();
    a.unmount();
    callsAvailable.value = true;
    inCall.value = true;
    const b = render(<CallButtons chat={chat()} />);
    expect(b.container.querySelectorAll('button:disabled')).toHaveLength(2);
  });
});

describe('call screen', () => {
  it('incoming: only accept and decline, both wired', () => {
    st({ phase: 'incoming', callId: 'x', chatId: 'c1', peerUserId: 'peer', video: false });
    render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('Incoming call');
    expect(screen.queryByLabelText('Mute')).toBeNull();
    fireEvent.click(screen.getByLabelText('Answer'));
    expect(h.mgr.accept).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Decline'));
    expect(h.mgr.decline).toHaveBeenCalled();
  });
  it('outgoing: calling line and one hang up button', () => {
    st({ phase: 'outgoing', callId: 'x', chatId: 'c1', peerUserId: 'peer', outgoing: true });
    render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('Calling…');
    fireEvent.click(screen.getByLabelText('End call'));
    expect(h.mgr.hangup).toHaveBeenCalled();
  });
  it('active audio call: timer, mute toggle, no camera controls', () => {
    st({ phase: 'active', callId: 'x', chatId: 'c1', peerUserId: 'peer', startedAt: Date.now() - 65_000 });
    render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('1:05');
    fireEvent.click(screen.getByLabelText('Mute'));
    expect(h.mgr.setMuted).toHaveBeenCalledWith(true);
    expect(screen.queryByLabelText('Camera off')).toBeNull();
  });
  it('active video call shows camera controls', () => {
    st({ phase: 'active', video: true, callId: 'x', chatId: 'c1', peerUserId: 'peer', startedAt: Date.now() });
    render(<CallScreen />);
    fireEvent.click(screen.getByLabelText('Camera off'));
    expect(h.mgr.setCameraOff).toHaveBeenCalledWith(true);
  });
  it('reconnecting shows the calm state; end reasons show one line and no buttons', () => {
    st({ phase: 'reconnecting', callId: 'x', chatId: 'c1', peerUserId: 'peer', startedAt: Date.now() });
    const r = render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('Reconnecting…');
    r.unmount();
    for (const [reason, text] of [['busy', 'Busy'], ['declined', 'Declined'], ['noanswer', 'No answer'], ['denied', 'Allow the microphone to call']] as const) {
      st({ phase: 'ended', endReason: reason, callId: 'x', chatId: 'c1', peerUserId: 'peer' });
      const x = render(<CallScreen />);
      expect(screen.getByRole('status').textContent).toBe(text);
      expect(x.container.querySelector('button')).toBeNull();
      x.unmount();
    }
  });
});

describe('call bubble', () => {
  const msg = (o: Partial<MessageView>): MessageView =>
    ({ kind: 'call', outgoing: false, body: { v: 1, t: 'call', callId: 'cid', callKey: 'k', video: false }, ...o }) as unknown as MessageView;
  it('plain entry without a recorded outcome', () => {
    render(<CallBubble msg={msg({})} />);
    expect(screen.getByText('Voice call')).toBeTruthy();
  });
  it('missed incoming call, declined, no answer and duration', () => {
    recordOutcome('cid', { reason: 'missed', outgoing: false, durationMs: 0 });
    const a = render(<CallBubble msg={msg({})} />);
    expect(screen.getByText('Missed call')).toBeTruthy();
    a.unmount();
    recordOutcome('cid', { reason: 'noanswer', outgoing: true, durationMs: 0 });
    const b = render(<CallBubble msg={msg({ outgoing: true })} />);
    expect(screen.getByText('No answer')).toBeTruthy();
    b.unmount();
    recordOutcome('cid', { reason: 'hangup', outgoing: true, durationMs: 83_000 });
    render(<CallBubble msg={msg({ outgoing: true, body: { v: 1, t: 'call', callId: 'cid', callKey: 'k', video: true } as never })} />);
    expect(screen.getByText('Video call · 1:23')).toBeTruthy();
  });
});


describe('direct connection setting', () => {
  it('toggles relay-only off and on, and hides without calls support', () => {
    const r = render(<DirectToggle />);
    expect(iceMode()).toBe('relay');
    fireEvent.click(screen.getByLabelText('Direct connection'));
    expect(iceMode()).toBe('all');
    fireEvent.click(screen.getByLabelText('Direct connection'));
    expect(iceMode()).toBe('relay');
    r.unmount();
    callsAvailable.value = false;
    expect(render(<DirectToggle />).container.querySelector('input')).toBeNull();
  });
});

describe('STUN-only (direct) mode in the UI', () => {
  it('settings show a read-only line instead of the toggle', () => {
    directOnly.value = true;
    const r = render(<DirectToggle />);
    expect(r.container.querySelector('input')).toBeNull();
    expect(screen.getByText('Calls connect directly: the other person can see your IP address.')).toBeTruthy();
  });
  it('the end screen explains a direct connection failure; a plain failure keeps "Connection lost"', () => {
    st({ phase: 'ended', endReason: 'failed', directFailed: true, chatId: 'c1', peerUserId: 'peer' });
    const a = render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('Could not connect directly. One of the phones is on a network that does not allow it (often mobile data). Try Wi-Fi.');
    a.unmount();
    st({ phase: 'ended', endReason: 'failed', directFailed: false, chatId: 'c1', peerUserId: 'peer' });
    render(<CallScreen />);
    expect(screen.getByRole('status').textContent).toBe('Connection lost');
  });
  it('the history records it as an ordinary failed call', () => {
    recordOutcome('cid', { reason: 'failed', outgoing: true, durationMs: 0 });
    render(<CallBubble msg={{ kind: 'call', outgoing: true, body: { v: 1, t: 'call', callId: 'cid', callKey: 'k', video: false } } as never} />);
    expect(screen.getByText('Voice call')).toBeTruthy();
  });
});

describe('loudness and screen-off controls', () => {
  const active = (p: Partial<CallState> = {}): void => st({ phase: 'active', callId: 'x', chatId: 'c1', peerUserId: 'peer', startedAt: Date.now(), ...p });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    screenOff.value = false;
    loud.value = false;
  });

  it('Loud toggles, is pressed when on and is remembered', () => {
    active();
    render(<CallScreen />);
    const b = screen.getByLabelText('Loud');
    expect(b.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(b);
    expect(screen.getByLabelText('Loud').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('calls.loud')).toBe('1');
    fireEvent.click(screen.getByLabelText('Loud'));
    expect(localStorage.getItem('calls.loud')).toBeNull();
  });

  it('Loud is not offered while ringing out; the screen-off button only in running audio calls', () => {
    st({ phase: 'outgoing', callId: 'x', chatId: 'c1', peerUserId: 'peer', outgoing: true });
    const a = render(<CallScreen />);
    expect(screen.queryByLabelText('Loud')).toBeNull();
    expect(screen.queryByLabelText('Screen off')).toBeNull();
    a.unmount();
    active({ video: true });
    const b = render(<CallScreen />);
    expect(screen.queryByLabelText('Screen off')).toBeNull();
    b.unmount();
    active();
    render(<CallScreen />);
    expect(screen.getByLabelText('Screen off')).toBeTruthy();
  });

  it('the button shows the black layer; taps do nothing (no hang-up, no mute); press-and-hold wakes', () => {
    vi.useFakeTimers();
    active();
    const r = render(<CallScreen />);
    fireEvent.click(screen.getByLabelText('Screen off'));
    const layer = r.container.querySelector('.call-screenoff')!;
    expect(layer).toBeTruthy();
    fireEvent.pointerDown(layer, { clientX: 5, clientY: 5, pointerId: 1 });
    act(() => void vi.advanceTimersByTime(HOLD_MS - 50));
    fireEvent.pointerUp(layer);
    fireEvent.click(layer);
    expect(r.container.querySelector('.call-screenoff')).toBeTruthy();
    expect(h.mgr.hangup).not.toHaveBeenCalled();
    expect(h.mgr.setMuted).not.toHaveBeenCalled();
    fireEvent.pointerDown(layer, { clientX: 5, clientY: 5, pointerId: 1 });
    act(() => void vi.advanceTimersByTime(HOLD_MS + 10));
    expect(r.container.querySelector('.call-screenoff')).toBeNull();
  });

  it('leaves the black layer when the call stops running', () => {
    active();
    const r = render(<CallScreen />);
    fireEvent.click(screen.getByLabelText('Screen off'));
    expect(r.container.querySelector('.call-screenoff')).toBeTruthy();
    act(() => void (h.state.value = { ...IDLE, phase: 'ended', endReason: 'hangup', chatId: 'c1', peerUserId: 'peer' }));
    expect(r.container.querySelector('.call-screenoff')).toBeNull();
    expect(screenOff.value).toBe(false);
  });

  describe('automatic entry after ~6 s idle', () => {
    const coarse = (on: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('coarse'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const idle = (): boolean => {
      act(() => void vi.advanceTimersByTime(IDLE_MS + 100));
      return !!document.querySelector('.call-screenoff');
    };
    beforeEach(() => vi.useFakeTimers());

    it('audio call, active, touch device, Loud off: enters; a tap postpones it', () => {
      coarse(true);
      active();
      render(<CallScreen />);
      act(() => void vi.advanceTimersByTime(IDLE_MS - 1000));
      fireEvent.pointerDown(screen.getByLabelText('Mute'));
      act(() => void vi.advanceTimersByTime(IDLE_MS - 1000));
      expect(document.querySelector('.call-screenoff')).toBeNull();
      expect(idle()).toBe(true);
    });
    it('never in a video call, with Loud on, on a mouse device, or while connecting / ringing / reconnecting', () => {
      coarse(true);
      active({ video: true });
      let r = render(<CallScreen />);
      expect(idle()).toBe(false);
      r.unmount();
      active();
      loud.value = true;
      r = render(<CallScreen />);
      expect(idle()).toBe(false);
      r.unmount();
      loud.value = false;
      coarse(false);
      r = render(<CallScreen />);
      expect(idle()).toBe(false);
      r.unmount();
      coarse(true);
      for (const phase of ['connecting', 'incoming', 'outgoing', 'reconnecting'] as const) {
        st({ phase, callId: 'x', chatId: 'c1', peerUserId: 'peer', outgoing: phase === 'outgoing' });
        r = render(<CallScreen />);
        expect(idle()).toBe(false);
        r.unmount();
      }
    });
    it('turning Loud on cancels the pending automatic entry', () => {
      coarse(true);
      active();
      render(<CallScreen />);
      act(() => void vi.advanceTimersByTime(IDLE_MS - 1000));
      fireEvent.click(screen.getByLabelText('Loud'));
      expect(idle()).toBe(false);
    });
  });
});
