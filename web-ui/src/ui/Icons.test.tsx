import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { IconSearch } from '../features/search/icons';
import * as Icons from './Icons';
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

describe('ADR-014 icon set', () => {
  const need = ['Reply', 'Copy', 'Forward', 'Select', 'Trash', 'Archive', 'Folder', 'BellOff', 'Palette', 'Globe', 'Moon', 'Eye', 'Lock', 'Key', 'Link', 'Phone', 'Device', 'Logout', 'Crown', 'Image', 'Sparkle'];
  it('has every icon of the contract: 24 grid, 1.75 stroke, currentColor, hidden from assistive tech', () => {
    for (const n of need) {
      const C = (Icons as unknown as Record<string, (p: object) => preact.JSX.Element>)[`Icon${n}`];
      expect(C, `Icon${n}`).toBeTypeOf('function');
      const svg = render(<C />).container.querySelector('svg')!;
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.getAttribute('stroke-width')).toBe('1.75');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.querySelector('path,circle,rect')).toBeTruthy();
    }
  });
});
