import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast, toasts } from './toast';

afterEach(() => {
  vi.useRealTimers();
  toasts.value = [];
});

describe('toast', () => {
  it('shows one at a time: a newer message replaces the older one instead of stacking over the screen', () => {
    toast('Bob joined');
    toast('Group photo updated');
    expect(toasts.value.map((x) => x.text)).toEqual(['Group photo updated']);
  });

  it('dismisses itself; an older timer does not remove a newer toast early', () => {
    vi.useFakeTimers();
    toast('first', 1000);
    vi.advanceTimersByTime(800);
    toast('second', 1000);
    vi.advanceTimersByTime(300); // the first timer fires: the second stays
    expect(toasts.value.map((x) => x.text)).toEqual(['second']);
    vi.advanceTimersByTime(800);
    expect(toasts.value).toEqual([]);
  });
});
