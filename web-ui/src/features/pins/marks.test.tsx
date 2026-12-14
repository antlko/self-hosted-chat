import { act, cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { PinMark } from '../messages/PinMark';
import { pinned, setPinned } from './marks';

afterEach(() => {
  cleanup();
  pinned.value = {};
});

describe('PinMark', () => {
  it('shows the pin icon only while the message is pinned in that chat, then fades out and goes', async () => {
    const { container } = render(<PinMark chatId="c" id="m1" />);
    expect(container.querySelector('.pin-mark')).toBeNull();
    act(() => setPinned('c', new Set(['m1'])));
    expect(container.querySelector('.pin-mark')).toBeTruthy();
    act(() => setPinned('c', new Set(['m1', 'm2'])));
    expect(container.querySelector('.pin-mark')).toBeTruthy();
    act(() => setPinned('c', new Set(['m2'])));
    expect(container.querySelector('.pin-mark.out')).toBeTruthy();
    await waitFor(() => expect(container.querySelector('.pin-mark')).toBeNull());
  });
  it('other chats and other messages are unaffected; setPinned(null) clears', () => {
    const a = render(<PinMark chatId="c" id="m1" />);
    const b = render(<PinMark chatId="d" id="m1" />);
    act(() => setPinned('c', new Set(['m1'])));
    expect(a.container.querySelector('.pin-mark')).toBeTruthy();
    expect(b.container.querySelector('.pin-mark')).toBeNull();
    act(() => setPinned('c', null));
    expect(pinned.value).toEqual({});
  });
});
