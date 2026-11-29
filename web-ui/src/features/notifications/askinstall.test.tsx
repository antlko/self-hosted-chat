import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import * as env from '../../pwa/env';
import * as inst from '../../pwa/install';
import { AskInstall, INSTALL_ASKED_KEY } from './AskInstall';

vi.mock('../../pwa/env', async (orig) => ({ ...(await orig<typeof env>()), isIOS: vi.fn(), isStandalone: vi.fn() }));
vi.mock('../../pwa/install', async (orig) => {
  const o = await orig<typeof inst>();
  return { ...o, promptInstall: vi.fn() };
});
const e = vi.mocked(env);
const i = vi.mocked(inst);
const app = <div data-testid="app">chat list</div>;
const fakeEvent = () => ({ prompt: vi.fn(), userChoice: Promise.resolve({ outcome: 'accepted' }) }) as unknown as inst.InstallPromptEvent;

beforeEach(() => {
  localStorage.clear();
  setDict({}, 'en');
  e.isIOS.mockReturnValue(false);
  e.isStandalone.mockReturnValue(false);
  i.promptInstall.mockResolvedValue(true);
  inst.installPrompt.value = null;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('one-time install step', () => {
  it('installed already: skipped, flag untouched', () => {
    e.isStandalone.mockReturnValue(true);
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByTestId('app')).toBeTruthy();
    expect(localStorage.getItem(INSTALL_ASKED_KEY)).toBeNull();
  });
  it('flag set: skipped even when installable', () => {
    localStorage.setItem(INSTALL_ASKED_KEY, '1');
    inst.installPrompt.value = fakeEvent();
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByTestId('app')).toBeTruthy();
  });
  it('prompt available: Install calls promptInstall from the tap, sets the flag, continues', async () => {
    inst.installPrompt.value = fakeEvent();
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByRole('heading', { name: 'Install the app' })).toBeTruthy();
    expect(screen.queryByTestId('app')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(i.promptInstall).toHaveBeenCalledOnce();
    await screen.findByTestId('app');
    expect(localStorage.getItem(INSTALL_ASKED_KEY)).toBe('1');
  });
  it('Not now continues without prompting and sets the flag', () => {
    inst.installPrompt.value = fakeEvent();
    render(<AskInstall>{app}</AskInstall>);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(i.promptInstall).not.toHaveBeenCalled();
    expect(screen.getByTestId('app')).toBeTruthy();
    expect(localStorage.getItem(INSTALL_ASKED_KEY)).toBe('1');
  });
  it('iOS tab: instruction with the Share icon, no install button, Got it continues', () => {
    e.isIOS.mockReturnValue(true);
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByRole('img', { name: 'Share' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.getByTestId('app')).toBeTruthy();
    expect(localStorage.getItem(INSTALL_ASKED_KEY)).toBe('1');
  });
  it('nothing available (desktop): skipped at once, flag untouched', () => {
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByTestId('app')).toBeTruthy();
    expect(localStorage.getItem(INSTALL_ASKED_KEY)).toBeNull();
  });
  it('Android: waits for a late event, shows the step when it arrives', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/120');
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.queryByTestId('app')).toBeNull();
    act(() => {
      inst.installPrompt.value = fakeEvent();
    });
    await screen.findByRole('button', { name: 'Install' });
    vi.restoreAllMocks();
  });
  it('Android: no event within the bounded wait: continues to the app', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/120');
    vi.useFakeTimers();
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.queryByTestId('app')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByTestId('app')).toBeTruthy();
    vi.restoreAllMocks();
  });
  it('never twice: after an answer a remount skips it', () => {
    inst.installPrompt.value = fakeEvent();
    const first = render(<AskInstall>{app}</AskInstall>);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    first.unmount();
    inst.installPrompt.value = fakeEvent();
    render(<AskInstall>{app}</AskInstall>);
    expect(screen.getByTestId('app')).toBeTruthy();
  });
});
