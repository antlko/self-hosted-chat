import { cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEASON_BG_IDS, canonSeasonBg } from '../../engine/profilebg';
import { ProfileHero } from './ProfileHero';

afterEach(cleanup);

const realGetContext = HTMLCanvasElement.prototype.getContext;
let reduce = false;
beforeEach(() => {
  reduce = false;
  localStorage.clear();
  document.documentElement.removeAttribute('data-lowfx');
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') ? reduce : false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const g = { addColorStop: () => undefined };
  const ctx = new Proxy({ createLinearGradient: () => g, createRadialGradient: () => g } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined), set: (t, k: string, v) => ((t[k] = v), true) });
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe(): void {
        this.cb([{ isIntersecting: true }]);
      }
      disconnect(): void {}
      unobserve(): void {}
    },
  );
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
});
afterEach(() => {
  vi.unstubAllGlobals();
  HTMLCanvasElement.prototype.getContext = realGetContext;
});

const kids = <span data-testid="kid">Ann</span>;

describe('ProfileHero', () => {
  it.each([undefined, '', 'pf-monsoon', 'pf-winter-4', 'azure', 'x;background:url(//evil)', '<img src=x onerror=alert(1)>', '__proto__'])('no art and a transparent wrapper for bg=%s', (bg) => {
    const r = render(
      <ProfileHero bg={bg} variant="info">
        {kids}
      </ProfileHero>,
    );
    const ph = r.container.querySelector('.ph') as HTMLElement;
    expect(ph.dataset.hasBg).toBe('0');
    expect(ph.className).toBe('ph ph-info');
    expect(r.container.querySelector('.ph-art')).toBeNull();
    expect(r.container.querySelector('.ph-content [data-testid="kid"]')).not.toBeNull();
  });

  it.each(['pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer', ...SEASON_BG_IDS])('%s: art (aria-hidden) with its sky behind the children', (bg) => {
    const r = render(
      <ProfileHero bg={bg} variant="list">
        {kids}
      </ProfileHero>,
    );
    const ph = r.container.querySelector('.ph') as HTMLElement;
    expect(ph.className).toBe('ph ph-list');
    expect(ph.dataset.hasBg).toBe('1');
    expect(ph.dataset.bg).toBe(bg);
    const art = ph.querySelector('.ph-art') as HTMLElement;
    expect(art.getAttribute('aria-hidden')).toBe('true');
    expect(art.querySelector(`.ph-sky[data-s="${canonSeasonBg(bg).slice(3)}"] canvas`)).not.toBeNull();
    expect(ph.querySelector('.ph-content [data-testid="kid"]')).not.toBeNull();
  });

  it('a legacy id keeps rendering (its preset art loads lazily)', async () => {
    const r = render(
      <ProfileHero bg="dusk" variant="drawer">
        {kids}
      </ProfileHero>,
    );
    await waitFor(() => expect(r.container.querySelector('.ph-art .wp-art[data-k="preset"][data-id="dusk"]')).not.toBeNull());
    cleanup();
    const c = render(
      <ProfileHero bg="c-azure" variant="info">
        {kids}
      </ProfileHero>,
    );
    await waitFor(() => expect(c.container.querySelector('.ph-art .wp-color')).not.toBeNull());
  });
});

describe('a season follows the animation rules', () => {
  const state = async (): Promise<string | undefined> => {
    const r = render(
      <ProfileHero bg="pf-summer-2" variant="info">
        {kids}
      </ProfileHero>,
    );
    const cv = r.container.querySelector('canvas.ph-cv') as HTMLCanvasElement;
    await waitFor(() => expect(cv.dataset.fx).toBeTruthy());
    // the lazy chunk mounts asynchronously: wait until it has painted its first frame decision
    await waitFor(() => expect(cv.width).toBeGreaterThan(0));
    const v = cv.dataset.fx;
    cleanup();
    return v;
  };
  it('auto: runs; still under reduced motion and low-effects mode', async () => {
    expect(await state()).toBe('run');
    reduce = true;
    expect(await state()).toBe('still');
    reduce = false;
    document.documentElement.setAttribute('data-lowfx', '');
    expect(await state()).toBe('run'); // low-effects mode only drops the glass blur
  });
  it('explicit on wins over reduced motion; explicit off stills it', async () => {
    reduce = true;
    localStorage.setItem('wp-animate', '1');
    expect(await state()).toBe('run');
    reduce = false;
    localStorage.setItem('wp-animate', '0');
    expect(await state()).toBe('still');
  });
  it('thumbnails (still) never run', async () => {
    const { ProfileArt } = await import('../wallpaper/ProfileArt');
    const r = render(<ProfileArt id="pf-winter" still />);
    const cv = r.container.querySelector('canvas.ph-cv') as HTMLCanvasElement;
    await waitFor(() => expect(cv.dataset.fx).toBe('still'));
    await waitFor(() => expect(cv.width).toBeGreaterThan(0));
    expect(cv.dataset.fx).toBe('still');
  });
});

describe('the theme kind', () => {
  it('a thumbnail is redrawn when the theme kind changes (data-theme), and the listeners are removed on unmount', async () => {
    let clears = 0;
    const g = { addColorStop: () => undefined };
    const ctx = new Proxy({ createLinearGradient: () => g, createRadialGradient: () => g } as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : k === 'clearRect' ? () => void clears++ : () => undefined),
      set: (t, k: string, v) => ((t[k] = v), true),
    });
    HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
    document.documentElement.setAttribute('data-theme', 'light');
    const { ProfileArt } = await import('../wallpaper/ProfileArt');
    const r = render(<ProfileArt id="pf-spring-3" still />);
    await waitFor(() => expect(clears).toBeGreaterThan(0));
    const before = clears;
    document.documentElement.setAttribute('data-theme', 'dark');
    await waitFor(() => expect(clears).toBeGreaterThan(before));
    r.unmount();
    await new Promise((res) => setTimeout(res, 30)); // effect cleanups run after the paint
    const after = clears;
    document.documentElement.setAttribute('data-theme', 'light');
    await new Promise((res) => setTimeout(res, 30));
    expect(clears).toBe(after);
    document.documentElement.removeAttribute('data-theme');
  });
});

describe('the layout contract flag', () => {
  const flag = (bg: string | undefined, variant: 'list' | 'drawer' | 'info') =>
    (render(<ProfileHero bg={bg} variant={variant}>{kids}</ProfileHero>).container.querySelector('.ph') as HTMLElement).dataset.season;
  it('every season id (also the bare v1.12.0 ids) in every placement is marked; a legacy art and no art are not', () => {
    for (const bg of ['pf-autumn', ...SEASON_BG_IDS])
      for (const v of ['list', 'drawer', 'info'] as const) {
        expect(flag(bg, v), `${bg} ${v}`).toBe('1');
        cleanup();
      }
    for (const bg of ['dusk', 'fx-snow', 'c-azure', undefined]) {
      expect(flag(bg, 'list')).toBeUndefined();
      cleanup();
    }
  });
});

describe('overhang (the snow goes on below the header)', () => {
  const ph = (variant: 'list' | 'drawer' | 'info', bg: string, overhang?: boolean) =>
    render(
      <ProfileHero bg={bg} variant={variant} overhang={overhang}>
        {kids}
      </ProfileHero>,
    ).container.querySelector('.ph') as HTMLElement;
  it('the list and the drawer always get it; a card only on request; a legacy art never; the sky is flagged for the taller box', () => {
    expect(ph('list', 'pf-winter-1').dataset.over).toBe('1');
    cleanup();
    expect(ph('drawer', 'pf-summer-2').dataset.over).toBe('1');
    cleanup();
    expect(ph('info', 'pf-spring-1').dataset.over).toBeUndefined();
    cleanup();
    const card = ph('info', 'pf-spring-1', true);
    expect(card.dataset.over).toBe('1');
    expect(card.querySelector('.ph-sky.ph-sky-over canvas')).not.toBeNull();
    cleanup();
    expect(ph('list', 'dusk').dataset.over).toBeUndefined();
  });
  it('no background: no art and no flag', () => {
    const r = render(
      <ProfileHero variant="list">
        {kids}
      </ProfileHero>,
    );
    expect((r.container.querySelector('.ph') as HTMLElement).dataset.over).toBeUndefined();
  });
});
