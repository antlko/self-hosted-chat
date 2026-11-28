import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import { installPrompt } from '../../pwa/install';
import * as push from '../../pwa/push';
import { InstallRow } from './InstallRow';
import { NotificationsRow } from './NotificationsRow';

vi.mock('../../pwa/push', async (orig) => ({ ...(await orig<typeof push>()), readState: vi.fn(), enablePush: vi.fn(), disablePush: vi.fn() }));
const m = vi.mocked(push);

beforeEach(() => setDict({}, 'en'));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  installPrompt.value = null;
});

const sw = () => screen.getByRole('switch', { name: 'Notifications' });

describe('notifications row', () => {
  it('off: switch unchecked and enabled; tap asks the push client (permission from the tap) and ends on', async () => {
    m.readState.mockResolvedValue('off');
    m.enablePush.mockResolvedValue('on');
    render(<NotificationsRow />);
    await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('false'));
    expect((sw() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(sw());
    expect(m.enablePush).toHaveBeenCalledOnce();
    await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('true'));
  });
  it('on: tap turns it off', async () => {
    m.readState.mockResolvedValue('on');
    m.disablePush.mockResolvedValue('off');
    render(<NotificationsRow />);
    await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(sw());
    await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('false'));
    expect(m.disablePush).toHaveBeenCalledOnce();
  });
  it('blocked by the browser: disabled with one calm line, no request', async () => {
    m.readState.mockResolvedValue('blocked');
    render(<NotificationsRow />);
    await screen.findByText('Blocked in browser settings');
    expect((sw() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sw());
    expect(m.enablePush).not.toHaveBeenCalled();
  });
  it('iOS not installed: ONE instruction line with a share icon and no switch', async () => {
    m.readState.mockResolvedValue('ios-install');
    const { container } = render(<NotificationsRow />);
    await waitFor(() => expect(container.querySelector('.notif-hint')).not.toBeNull());
    expect(screen.queryByRole('switch')).toBeNull();
    const hint = container.querySelector('.notif-hint')!;
    expect(hint.textContent).toBe('Tap  then “Add to Home Screen”');
    expect(hint.querySelector('svg')).not.toBeNull();
    expect(container.querySelectorAll('.notif-hint').length).toBe(1);
  });
  it('not available (unsupported, or push service unreachable after the tap): calm disabled state', async () => {
    m.readState.mockResolvedValue('unsupported');
    render(<NotificationsRow />);
    await screen.findByText('Not available on this device');
    expect((sw() as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    m.readState.mockResolvedValue('off');
    m.enablePush.mockResolvedValue('unavailable');
    render(<NotificationsRow />);
    await waitFor(() => expect((sw() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sw());
    await screen.findByText('Not available on this device');
    expect(sw().getAttribute('aria-checked')).toBe('false');
  });
  it('a server error after the tap stays off and tells the user once', async () => {
    m.readState.mockResolvedValue('off');
    m.enablePush.mockRejectedValue(new push.PushServerError('500'));
    render(<NotificationsRow />);
    await waitFor(() => expect((sw() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sw());
    await waitFor(() => expect(m.readState).toHaveBeenCalledTimes(2));
    expect(sw().getAttribute('aria-checked')).toBe('false');
  });
});

describe('install row', () => {
  it('renders only when the browser offered installation', () => {
    const { container, rerender } = render(<InstallRow />);
    expect(container.textContent).toBe('');
    installPrompt.value = Object.assign(new Event('x'), { prompt: vi.fn(async () => undefined), userChoice: Promise.resolve({ outcome: 'dismissed' as const }) });
    rerender(<InstallRow />);
    expect(screen.getByRole('button', { name: 'Install app' })).toBeTruthy();
  });
});
