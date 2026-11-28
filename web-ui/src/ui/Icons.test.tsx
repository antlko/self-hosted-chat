import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { IconSearch } from '../features/search/icons';
import { IconBack, IconClose } from './Icons';

describe('icons keep the caller class', () => {
  it('search icon merges class (the search field positions its icon with sr-ico)', () => {
    const { container } = render(<IconSearch class="sr-ico" />);
    const svg = container.querySelector('svg')!;
    expect(svg.classList.contains('icon')).toBe(true);
    expect(svg.classList.contains('sr-ico')).toBe(true);
  });
  it('shared icons keep their own classes and add the caller class', () => {
    const a = render(<IconBack class="x" />).container.querySelector('svg')!;
    expect(['icon', 'icon-flip', 'x'].every((c) => a.classList.contains(c))).toBe(true);
    const b = render(<IconClose />).container.querySelector('svg')!;
    expect(b.getAttribute('class')).toBe('icon');
  });
});
