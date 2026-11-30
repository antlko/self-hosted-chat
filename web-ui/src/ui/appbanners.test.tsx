import { render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppBanners } from './AppBanners';
import { appBanners } from './extensions';

afterEach(() => {
  appBanners.clear();
  vi.restoreAllMocks();
});

describe('appBanners', () => {
  it('renders registered strips in order, skips null ones and publishes --banner-h while something shows', () => {
    appBanners.register('b', 20, () => <div>second</div>);
    appBanners.register('a', 10, () => <div>first</div>);
    appBanners.register('z', 30, () => null);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ height: 36 } as DOMRect);
    const r = render(<AppBanners />);
    expect([...r.container.querySelectorAll('.app-banners > div')].map((d) => d.textContent)).toEqual(['first', 'second']);
    expect(screen.getByText('first')).toBeTruthy();
    expect(document.documentElement.style.getPropertyValue('--banner-h')).toBe('36px');
    expect(document.documentElement.style.getPropertyValue('--safe-t')).toBe('0px');
    r.unmount();
    expect(document.documentElement.style.getPropertyValue('--banner-h')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--safe-t')).toBe('');
  });
  it('an empty registry leaves the layout alone', () => {
    const r = render(<AppBanners />);
    expect(document.documentElement.style.getPropertyValue('--banner-h')).toBe('');
    r.unmount();
  });
});
