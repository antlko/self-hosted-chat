import { act, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { presenceVersion } from '../../app/presence';
import { connection, setEngineForTests } from '../../app/state';
import type { Engine, PresenceInfo } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { usePresenceText } from './usePresenceText';

function Line({ id, chat }: { id: string | undefined; chat?: string }) {
  return <span data-testid="line">{usePresenceText(id, chat)}</span>;
}
const line = () => screen.getByTestId('line').textContent;

let info: PresenceInfo | undefined;
let typing = false;
beforeEach(() => {
  typing = false;
  setDict(en, 'en');
  info = undefined;
  connection.value = 'connected';
  setEngineForTests({ presenceOf: () => info, isTyping: () => typing } as unknown as Engine);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('presence line (UI store)', () => {
  it('follows engine updates (presence event bumps the version) and shows nothing for unknown / hidden peers', () => {
    render(<Line id="p" />);
    expect(line()).toBe('');
    info = { online: true, lastSeenAt: null };
    act(() => void presenceVersion.value++);
    expect(line()).toBe('online');
    info = { online: false, lastSeenAt: null }; // peer hides it: no "recently" fallback
    act(() => void presenceVersion.value++);
    expect(line()).toBe('');
  });

  it('shows nothing while the client is not connected (nothing stale-looking) and comes back on reconnect', () => {
    info = { online: true, lastSeenAt: null };
    render(<Line id="p" />);
    expect(line()).toBe('online');
    act(() => void (connection.value = 'waiting'));
    expect(line()).toBe('');
    act(() => void (connection.value = 'connecting'));
    expect(line()).toBe('');
    act(() => void (connection.value = 'connected'));
    expect(line()).toBe('online');
  });

  it('"typing…" replaces the presence text while the peer types in this chat, and goes back afterwards', () => {
    info = { online: true, lastSeenAt: null };
    render(<Line id="p" chat="c" />);
    expect(line()).toBe('online');
    typing = true;
    act(() => void presenceVersion.value++);
    expect(line()).toBe('typing…');
    act(() => void (connection.value = 'waiting')); // disconnected: nothing stale, not even "typing"
    expect(line()).toBe('');
    act(() => void (connection.value = 'connected'));
    typing = false;
    act(() => void presenceVersion.value++);
    expect(line()).toBe('online');
  });

  it('no peer id (groups, closed chats) -> nothing', () => {
    info = { online: true, lastSeenAt: null };
    render(<Line id={undefined} />);
    expect(line()).toBe('');
  });

  it('relative text is recomputed every 60 s (crossing midnight turns "today" into "yesterday") and when the tab becomes visible', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 23, 59, 30));
    info = { online: false, lastSeenAt: new Date(2026, 11, 12, 23, 50).getTime() };
    render(<Line id="p" />);
    expect(line()).toContain('last seen today at');
    act(() => void vi.advanceTimersByTime(60_000));
    expect(line()).toContain('last seen yesterday at');

    vi.setSystemTime(new Date(2026, 11, 14, 10, 0, 0)); // a long sleep: only the visibility event refreshes before the next tick
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(line()).toMatch(/^last seen (12 Dec|Dec 12) at /) // 12/24 h format follows the browser locale;
  });
});
