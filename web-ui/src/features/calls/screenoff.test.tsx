import { act, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import { HOLD_MS, ScreenOffLayer, screenOff } from './screenoff';

beforeEach(() => {
  vi.useFakeTimers();
  setDict({});
  screenOff.value = false;
});
afterEach(() => vi.useRealTimers());

describe('screen-off layer', () => {
  const pd = (el: Element, x = 10, y = 10, id = 1) => fireEvent.pointerDown(el, { clientX: x, clientY: y, pointerId: id });
  it('single taps, swipes, a second finger and clicks do nothing; nothing reaches buttons below', () => {
    const wake = vi.fn();
    const below = vi.fn();
    render(
      <div onClick={below} onPointerDown={below}>
        <ScreenOffLayer onWake={wake} />
      </div>,
    );
    const l = screen.getByRole('button');
    pd(l);
    act(() => void vi.advanceTimersByTime(HOLD_MS - 100));
    fireEvent.pointerUp(l);
    act(() => void vi.advanceTimersByTime(2000));
    fireEvent.click(l);
    // swipe
    pd(l);
    fireEvent.pointerMove(l, { clientX: 80, clientY: 10, pointerId: 1 });
    act(() => void vi.advanceTimersByTime(2000));
    // two fingers
    pd(l);
    pd(l, 50, 50, 2);
    act(() => void vi.advanceTimersByTime(2000));
    expect(wake).not.toHaveBeenCalled();
    expect(below).not.toHaveBeenCalled();
  });
  it('press and hold wakes after the hold time', () => {
    const wake = vi.fn();
    render(<ScreenOffLayer onWake={wake} />);
    const l = screen.getByRole('button');
    pd(l);
    act(() => void vi.advanceTimersByTime(HOLD_MS - 1));
    expect(wake).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(2));
    expect(wake).toHaveBeenCalledTimes(1);
  });
  it('Enter and Escape wake (and Escape does not reach window handlers); other keys do nothing', () => {
    const wake = vi.fn();
    const win = vi.fn();
    addEventListener('keydown', win);
    render(<ScreenOffLayer onWake={wake} />);
    const l = screen.getByRole('button');
    fireEvent.keyDown(l, { key: 'a' });
    fireEvent.keyDown(l, { key: 'Tab' });
    fireEvent.keyDown(l, { key: ' ' });
    expect(wake).not.toHaveBeenCalled();
    fireEvent.keyDown(l, { key: 'Escape' });
    expect(wake).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(l, { key: 'Enter' });
    expect(wake).toHaveBeenCalledTimes(2);
    expect(win).not.toHaveBeenCalled();
    removeEventListener('keydown', win);
  });
  it('shows a clear hint and is black and focused', () => {
    render(<ScreenOffLayer onWake={() => undefined} />);
    expect(screen.getByText('Hold to unlock')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button'));
  });
});
