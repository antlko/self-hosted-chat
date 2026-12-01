import { act, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { presenceVersion } from '../app/presence';
import { connection, setEngineForTests } from '../app/state';
import type { Engine, PresenceInfo } from '../engine';
import { Marquee } from './Marquee';
import { OnlineDot, PresenceAvatar } from './PresenceAvatar';

let info: PresenceInfo | undefined;
beforeEach(() => {
  info = undefined;
  connection.value = 'connected';
  setEngineForTests({ presenceOf: () => info } as unknown as Engine);
});

describe('online dot', () => {
  it('shows only while the peer is online and we are connected, and follows presence events', () => {
    const { container } = render(<PresenceAvatar peerId="p" id="chat" name="Bob" />);
    expect(container.querySelector('.online-dot')).toBeNull();
    info = { online: true, lastSeenAt: null };
    act(() => void presenceVersion.value++);
    expect(container.querySelector('.online-dot')).not.toBeNull();
    info = { online: false, lastSeenAt: 1 };
    act(() => void presenceVersion.value++);
    expect(container.querySelector('.online-dot')).toBeNull();
    info = { online: true, lastSeenAt: null };
    act(() => void presenceVersion.value++);
    act(() => void (connection.value = 'waiting')); // nothing stale while offline
    expect(container.querySelector('.online-dot')).toBeNull();
  });

  it('no peer (groups, closed chats) never shows a dot', () => {
    info = { online: true, lastSeenAt: null };
    const { container } = render(<OnlineDot userId={undefined} />);
    expect(container.querySelector('.online-dot')).toBeNull();
  });
});

describe('marquee', () => {
  const widths = { inner: 0, outer: 100 };
  const origOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origClient = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('marquee-in') ? widths.inner : 0; } });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('marquee') ? widths.outer : 0; } });
  });
  afterEach(() => {
    if (origOffset) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffset);
    if (origClient) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClient);
  });

  it('plain text when it fits', () => {
    widths.inner = 90;
    const { container } = render(<Marquee text="last seen today at 14:32" />);
    expect(container.querySelector('.marquee')!.classList.contains('run')).toBe(false);
    expect(container.querySelector<HTMLElement>('.marquee-in')!.style.getPropertyValue('--shift')).toBe('');
  });

  it('slides by exactly the hidden width when the text does not fit', () => {
    widths.inner = 340;
    const { container } = render(<Marquee text="last seen on 12 Dec 2025 at 09:05" />);
    expect(container.querySelector('.marquee')!.classList.contains('run')).toBe(true);
    const inner = container.querySelector<HTMLElement>('.marquee-in')!;
    expect(inner.style.getPropertyValue('--shift')).toBe('-240px');
    expect(parseFloat(inner.style.getPropertyValue('--dur'))).toBeGreaterThanOrEqual(5);
  });
});
