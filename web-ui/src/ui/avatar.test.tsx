import { fireEvent, render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { Avatar } from './Avatar';

const SRC = 'data:image/jpeg;base64,/9j/AAAA';

describe('Avatar', () => {
  it('without src: initials, as before', () => {
    const { container } = render(<Avatar id="u1" name="Ann Lee" size={40} />);
    expect(container.textContent).toBe('AL');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.avatar')!.getAttribute('aria-hidden')).toBe('true');
  });
  it('with src: a decorative, non-draggable, async-decoded image of the same size', () => {
    const { container } = render(<Avatar id="u1" name="Ann Lee" size={40} src={SRC} />);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe(SRC);
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('draggable')).toBe('false');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(container.querySelector('.avatar')!.getAttribute('style')).toContain('--s: 40px');
    expect(container.textContent).toBe('');
  });
  it('falls back to the initials when the image cannot be decoded, and tries again for a different src', () => {
    const { container, rerender } = render(<Avatar id="u1" name="Ann Lee" src={SRC} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('AL');
    rerender(<Avatar id="u1" name="Ann Lee" src={SRC + 'B'} />);
    expect(container.querySelector('img')).not.toBeNull();
  });
});
