import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toasts } from '../../app/toast';
import { setDict } from '../../i18n';
import * as push from '../../pwa/push';
import { AskNotifications, ASKED_KEY } from './AskNotifications';

vi.mock('../../pwa/push', async (orig) => ({ ...(await orig<typeof push>()), readState: vi.fn(), enablePush: vi.fn() }));
const m = vi.mocked(push);
const app = <div data-testid="app">chat list</div>;

beforeEach(() => {
  localStorage.clear();
  toasts.value = [];
  setDict({}, 'en');
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('one-time notification question', () => {
  it('state off and never asked: full-screen question instead of the app', async () => {
    m.readState.mockResolvedValue('off');
    render(<AskNotifications>{app}</AskNotifications>);
    await screen.findByRole('heading', { name: 'Get notified about new messages' });
    expect(screen.queryByTestId('app')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });
  it.each(['blocked', 'on', 'unsupported', 'unavailable', 'ios-install'] as const)('state %s: no question, the app shows at once, nothing is requested', async (s) => {
    m.readState.mockResolvedValue(s);
    render(<AskNotifications>{app}</AskNotifications>);
    await screen.findByTestId('app');
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
    expect(m.enablePush).not.toHaveBeenCalled();
    expect(localStorage.getItem(ASKED_KEY)).toBeNull(); // asked later if it becomes possible (e.g. the iOS app gets installed)
  });
  it('Turn on calls enablePush straight from the tap, sets the flag and continues to the app', async () => {
    m.readState.mockResolvedValue('off');
    m.enablePush.mockResolvedValue('on');
    render(<AskNotifications>{app}</AskNotifications>);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect(m.enablePush).toHaveBeenCalledOnce();
    await screen.findByTestId('app');
    expect(localStorage.getItem(ASKED_KEY)).toBe('1');
  });
  it('a server error continues to the app and tells the person once', async () => {
    m.readState.mockResolvedValue('off');
    m.enablePush.mockRejectedValue(new push.PushServerError('500'));
    render(<AskNotifications>{app}</AskNotifications>);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    await screen.findByTestId('app');
    expect(localStorage.getItem(ASKED_KEY)).toBe('1');
    expect(toasts.value.map((x) => x.text)).toEqual(['Something went wrong']);
  });
  it('Not now sets the flag, requests nothing and continues', async () => {
    m.readState.mockResolvedValue('off');
    render(<AskNotifications>{app}</AskNotifications>);
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await screen.findByTestId('app');
    expect(localStorage.getItem(ASKED_KEY)).toBe('1');
    expect(m.enablePush).not.toHaveBeenCalled();
  });
  it('never twice: with the flag set the state is not even read', async () => {
    localStorage.setItem(ASKED_KEY, '1');
    m.readState.mockResolvedValue('off');
    render(<AskNotifications>{app}</AskNotifications>);
    await waitFor(() => expect(screen.getByTestId('app')).toBeTruthy());
    expect(m.readState).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });
});
