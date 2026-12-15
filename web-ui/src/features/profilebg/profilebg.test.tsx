import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { ProfileArt } from '../wallpaper/ProfileArt';
import { ProfileBgScreen } from './ProfileBgScreen';

configure({ asyncUtilTimeout: 5000 });
afterEach(cleanup);

describe('ProfileBgScreen', () => {
  let profile: { name: string; bg?: string; bgShare?: boolean } | undefined;
  const setBg = vi.fn(async () => undefined);
  beforeEach(() => {
    setDict(en, 'en');
    setBg.mockClear();
    setEngineForTests({ me: { userId: 'me' }, getProfile: async () => profile, setProfileBackground: setBg } as unknown as Engine);
  });

  it('without a profile name: every tile, the switch and Save are disabled and a hint says why', async () => {
    profile = undefined;
    render(<ProfileBgScreen />);
    expect(await screen.findByTestId('pb-noname')).toHaveProperty('textContent', expect.stringContaining('Set your name'));
    for (const r of screen.getAllByRole('radio')) expect((r as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('pb-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('with a profile: tiles are enabled, a pick + the switch + Save call the engine once with both values', async () => {
    profile = { name: 'Ann' };
    render(<ProfileBgScreen />);
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Northern lights' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('pb-noname')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Northern lights' }));
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByTestId('pb-save'));
    await waitFor(() => expect(setBg).toHaveBeenCalledTimes(1));
    expect(setBg).toHaveBeenCalledWith('fx-aurora', true);
  });
});

const realGetContext = HTMLCanvasElement.prototype.getContext;
describe('ProfileArt animation pausing (animated banner follows the wallpaper rules)', () => {
  let reduce = false;
  let hidden = false;
  beforeEach(() => {
    reduce = false;
    hidden = false;
    localStorage.clear();
    document.documentElement.removeAttribute('data-lowfx');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') ? reduce : false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const g = { addColorStop: () => undefined };
    const ctx = new Proxy({ createLinearGradient: () => g, createRadialGradient: () => g } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined), set: (t, k: string, v) => ((t[k] = v), true) });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
        observe(): void {
          this.cb([{ isIntersecting: true }]); // on screen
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
  const fx = async (): Promise<string | undefined> => {
    const c = render(<ProfileArt id="fx-stars" />);
    const o = c.container.querySelector('canvas.wp-fx') as HTMLCanvasElement;
    await waitFor(() => expect(o.dataset.fx).toBeTruthy());
    const v = o.dataset.fx;
    cleanup();
    return v;
  };
  it('runs when nothing forbids it (control)', async () => {
    expect(await fx()).toBe('run');
  });
  it('the still frame under reduced motion, low-effects mode and a hidden page; thumbnails never run', async () => {
    reduce = true;
    expect(await fx()).toBe('still');
    reduce = false;
    document.documentElement.setAttribute('data-lowfx', '');
    expect(await fx()).toBe('still');
    document.documentElement.removeAttribute('data-lowfx');
    hidden = true;
    expect(await fx()).toBe('still');
    hidden = false;
    const c = render(<ProfileArt id="fx-stars" still />);
    const o = c.container.querySelector('canvas.wp-fx') as HTMLCanvasElement;
    await waitFor(() => expect(o.dataset.fx).toBeTruthy());
    expect(o.dataset.fx).toBe('still');
  });
});
