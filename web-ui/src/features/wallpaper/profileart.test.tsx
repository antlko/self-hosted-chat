import { cleanup, render } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { SEASON_BG_IDS, canonSeasonBg } from '../../engine/profilebg';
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
  it.each(['pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer', ...SEASON_BG_IDS])('%s is drawn by the season scene (sky + canvas), as a still tile', (id) => {
    const r = render(<ProfileArt id={id} still />);
    const art = r.container.querySelector('.wp-art[data-k="season"]') as HTMLElement;
    expect(art.dataset.bg).toBe(id);
    expect(art.querySelector(`.ph-sky[data-s="${canonSeasonBg(id).slice(3)}"] canvas.ph-cv`)).not.toBeNull();
  });
  it.each(['', undefined, 'c-nope', 'pf-monsoon', 'pf-winter-4', 'pf-', 'azure', 'fx-future', '__proto__', 'x;background:url(//evil)', '<img src=x onerror=alert(1)>'])('draws nothing for %s', (id) => {
    const r = render(<ProfileArt id={id} />);
    expect(r.container.innerHTML).toBe('');
  });
});
