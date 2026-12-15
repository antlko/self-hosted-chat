import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Engine } from '../engine';
import { setDict } from '../i18n';
import en from '../i18n/en.json';

// ScreenHost (inside Shell): a screen stays mounted while it slides out and goes away on its animationend (fallback timer otherwise).
vi.mock('../features/chats/ChatList', () => ({ ChatList: () => null }));
vi.mock('../features/chats/NewChat', async () => {
  const { Screen } = await import('../ui/Screen');
  return { NewChat: () => <Screen title="New" back="/"><p>new chat screen</p></Screen> };
});
vi.mock('../features/chats/Resizer', () => ({ Resizer: () => null, applyWidth: () => undefined }));
vi.mock('../features/messages/ChatView', () => ({ ChatView: () => null }));
vi.mock('../features/chats/rowMenu', () => ({ RowMenuHost: () => null }));
vi.mock('../ui/AppBanners', () => ({ AppBanners: () => null }));
vi.mock('../ui/overlays', async (orig) => ({ ...(await orig<typeof import('../ui/overlays')>()), OverlayHost: () => null }));
vi.mock('../ui/Toasts', () => ({ Toasts: () => null }));
vi.mock('./goneChat', () => ({ useLeaveDeletedChat: () => undefined }));

import { path } from './router';
import { Shell } from './Shell';
import { clearEntry, setEngineForTests } from './state';

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({} as unknown as Engine);
  history.replaceState({ depth: 0 }, '', '/');
  path.value = '/';
  clearEntry();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const screenEl = (c: Element) => c.querySelector<HTMLElement>('.screen');

describe('ScreenHost', () => {
  it('mounts the screen (an .rm-fade surface), keeps it while it slides out and unmounts on its animationend', async () => {
    const { container, findByText } = render(<Shell />);
    expect(screenEl(container)).toBeNull();
    act(() => void (path.value = '/new'));
    await findByText('new chat screen');
    const el = screenEl(container)!;
    expect(el.classList.contains('rm-fade')).toBe(true);
    expect(el.classList.contains('leaving')).toBe(false);
    act(() => void (path.value = '/'));
    expect(screenEl(container)).toBe(el); // still there, sliding out
    expect(el.classList.contains('leaving')).toBe(true);
    expect(el.getAttribute('aria-hidden')).toBe('true');
    fireEvent.animationEnd(el.firstElementChild!); // a child's animation is not the screen's
    expect(screenEl(container)).toBe(el);
    fireEvent.animationEnd(el);
    expect(screenEl(container)).toBeNull();
  });

  it('without any animationend (no animation at all) the fallback timer unmounts it after 200 + 80 ms, not before', async () => {
    const { container, findByText } = render(<Shell />);
    act(() => void (path.value = '/new'));
    await findByText('new chat screen');
    vi.useFakeTimers();
    act(() => void (path.value = '/'));
    act(() => void vi.advanceTimersByTime(250));
    expect(screenEl(container)).not.toBeNull();
    act(() => void vi.advanceTimersByTime(40));
    expect(screenEl(container)).toBeNull();
  });

  it('going back to a screen while the old one slides out brings a live screen (not a leaving one)', async () => {
    const { container, findByText } = render(<Shell />);
    act(() => void (path.value = '/new'));
    await findByText('new chat screen');
    act(() => void (path.value = '/'));
    act(() => void (path.value = '/new'));
    expect(screenEl(container)!.classList.contains('leaving')).toBe(false);
    expect(screenEl(container)!.getAttribute('aria-hidden')).toBe('false');
  });
});

describe('ScreenHost sequences', () => {
  it.each([
    ['new -> chat', ['/new', '/c/a']],
    ['new -> invite -> chat', ['/new', '/c/a/invite', '/c/a']],
  ])('%s leaves no .screen', async (_n, seq) => {
    const { container, findByText } = render(<Shell />);
    vi.useFakeTimers();
    for (const p of seq) act(() => void (path.value = p));
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(screenEl(container)).toBeNull();
    void findByText;
  });

  it('a screen that is sliding out no longer reacts to Esc (a second Esc must not pop the history again)', async () => {
    const { container, findByText } = render(<Shell />);
    history.replaceState({ depth: 1 }, '', '/c/a');
    act(() => void (path.value = '/new'));
    await findByText('new chat screen');
    const back = vi.spyOn(history, 'back');
    act(() => void (path.value = '/c/a')); // the screen now slides out
    expect(screenEl(container)!.classList.contains('leaving')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(back).not.toHaveBeenCalled();
    expect(path.value).toBe('/c/a');
  });
});
