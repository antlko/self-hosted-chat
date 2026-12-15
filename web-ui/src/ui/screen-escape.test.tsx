import { fireEvent, render } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';

const goBack = vi.fn();
vi.mock('../app/router', () => ({ goBack: (...a: unknown[]) => goBack(...a) }));
const { Screen } = await import('./Screen');

afterEach(() => goBack.mockReset());

describe('Screen and Escape', () => {
  it('Escape goes back, unless another handler already used the key (a closed popup must not also close the screen)', () => {
    render(<Screen title="T" back="/">x</Screen>);
    const used = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    used.preventDefault();
    window.dispatchEvent(used);
    expect(goBack).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(goBack).toHaveBeenCalledWith('/');
  });
});
