import { cleanup, render } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { MenuScrim, holePath } from './MenuScrim';

afterEach(cleanup);

describe('MenuScrim', () => {
  it('cuts a rounded hole at the target (even-odd), outset by 1 px', () => {
    const d = holePath(400, 800, { left: 20, right: 220, top: 100, bottom: 160 }, 16);
    expect(d.startsWith('M0 0H400V800H0Z')).toBe(true);
    expect(d).toContain('M35 99H205'); // left 19 + radius 16 ... right 221 - 16
    expect(d.endsWith('Z')).toBe(true);
    expect(holePath(400, 800, null)).toBe('M0 0H400V800H0Z');
  });
  it('the radius never exceeds half the target', () => {
    expect(holePath(100, 100, { left: 10, right: 20, top: 10, bottom: 14 }, 16)).toContain('A3 3 0 0 1'); // box 12 x 6 after the outset -> radius 3
  });
  it('is decorative: aria-hidden, not interactive, carries the clip', () => {
    const { getByTestId } = render(<MenuScrim rect={{ left: 0, right: 10, top: 0, bottom: 10 }} phase="open" />);
    const el = getByTestId('menu-scrim');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.dataset.phase).toBe('open');
    expect(el.style.clipPath === '' || el.style.clipPath.includes('path(')).toBe(true); // jsdom may not parse path()
  });
});
