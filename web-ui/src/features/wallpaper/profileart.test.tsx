import { cleanup, render } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { InfoBackdrop } from './InfoBackdrop';
import { ProfileArt } from './ProfileArt';

afterEach(cleanup);

describe('ProfileArt: only ids of our own tables are drawn', () => {
  it('a palette colour is a gradient from OUR palette; a preset is drawn as a preset', () => {
    const c = render(<ProfileArt id="c-azure" />);
    const el = c.container.querySelector('.wp-color') as HTMLElement;
    expect(el.style.background).toContain('linear-gradient');
    cleanup();
    const p = render(<ProfileArt id="dusk" still />);
    expect(p.container.querySelector('.wp-art[data-k="preset"][data-id="dusk"]')).not.toBeNull();
  });
  it.each(['', undefined, 'c-nope', 'azure', 'fx-future', '__proto__', 'x;background:url(//evil)', '<img src=x onerror=alert(1)>'])('draws nothing for %s', (id) => {
    const r = render(<ProfileArt id={id} />);
    expect(r.container.innerHTML).toBe('');
  });
});

describe('InfoBackdrop precedence', () => {
  it('a profile background wins and says so; no bg and no chat draws nothing', () => {
    const r = render(<InfoBackdrop bg="c-ruby" />);
    const b = r.container.querySelector('[data-testid="info-backdrop"]') as HTMLElement;
    expect(b.dataset.source).toBe('profile');
    expect(b.dataset.bg).toBe('c-ruby');
    cleanup();
    expect(render(<InfoBackdrop />).container.innerHTML).toBe('');
  });
});
