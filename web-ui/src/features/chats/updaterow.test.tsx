import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import { serverBuild } from '../../api/serverBuild';
import { updateStale } from '../../pwa/register';
import { UpdateRow, VersionLabel } from './UpdateRow';

const m = vi.hoisted(() => ({ check: vi.fn(), apply: vi.fn() }));
vi.mock('../../pwa/version', async (orig) => ({ ...(await orig<typeof import('../../pwa/version')>()), APP_BUILD: 'aaaaaaaa11111111' }));
vi.mock('../../pwa/register', async () => {
  const { signal: s } = await import('@preact/signals');
  return { updateReady: s(false), updateStale: s(false), checkNow: () => m.check(), applyUpdate: () => m.apply() };
});

beforeEach(() => {
  setDict({}, 'en');
  m.check.mockReset();
  m.apply.mockReset();
  updateStale.value = false;
  serverBuild.value = null;
});
afterEach(cleanup);

const row = () => screen.getByRole('button', { name: /Check for updates|Checking|latest|Update and reload|offline/ });

describe('menu: check for updates', () => {
  it('shows the version label', () => {
    render(<VersionLabel />);
    expect(screen.getByText(/^Version /)).toBeTruthy();
  });

  it('checking, then "You have the latest version"', async () => {
    let done!: (v: string) => void;
    m.check.mockReturnValue(new Promise((r) => (done = r)));
    render(<UpdateRow />);
    fireEvent.click(row());
    expect(screen.getByRole('button', { name: /Checking/ }).getAttribute('aria-busy')).toBe('true');
    done('current');
    await waitFor(() => expect(screen.getByRole('button', { name: 'You have the latest version' })).toBeTruthy());
  });

  it('an update found is applied by tapping the same item', async () => {
    m.check.mockResolvedValue('ready');
    m.apply.mockResolvedValue('started');
    render(<UpdateRow />);
    fireEvent.click(row());
    const go = await screen.findByRole('button', { name: /Update and reload/ });
    expect(screen.getByText('Update found')).toBeTruthy();
    fireEvent.click(go);
    await waitFor(() => expect(m.apply).toHaveBeenCalledOnce());
  });

  it('a stale cache result is also "update found" (the tap does the hard reset inside applyUpdate)', async () => {
    m.check.mockResolvedValue('stale');
    render(<UpdateRow />);
    fireEvent.click(row());
    expect(await screen.findByRole('button', { name: /Update and reload/ })).toBeTruthy();
  });

  it('offline', async () => {
    m.check.mockResolvedValue('offline');
    render(<UpdateRow />);
    fireEvent.click(row());
    expect(await screen.findByRole('button', { name: /Could not check \(offline\)/ })).toBeTruthy();
  });

  it('an active call holds even the explicit update', async () => {
    m.check.mockResolvedValue('ready');
    m.apply.mockResolvedValue('call'); // the guard itself lives in applyUpdate (register.test.ts)
    render(<UpdateRow />);
    fireEvent.click(row());
    fireEvent.click(await screen.findByRole('button', { name: /Update and reload/ }));
    expect(await screen.findByText('Finish the call first')).toBeTruthy();
  });

  it('a guarded reset says so', async () => {
    m.check.mockResolvedValue('stale');
    m.apply.mockResolvedValue('none');
    render(<UpdateRow />);
    fireEvent.click(row());
    const go = await screen.findByRole('button', { name: /Update and reload/ });
    updateStale.value = true; // a version is still known, the reset did not start
    fireEvent.click(go);
    expect(await screen.findByText(/Ask the server owner to clear the cache/)).toBeTruthy();
  });

  it('"found" but nothing waits any more: looks again instead of showing a wrong message', async () => {
    m.check.mockResolvedValueOnce('ready').mockResolvedValueOnce('current');
    m.apply.mockResolvedValue('none');
    render(<UpdateRow />);
    fireEvent.click(row());
    fireEvent.click(await screen.findByRole('button', { name: /Update and reload/ }));
    expect(await screen.findByRole('button', { name: 'You have the latest version' })).toBeTruthy();
    expect(m.check).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/clear the cache/)).toBeNull();
  });

  it('shows the build the live connection announced, even when nothing else is known; tapping looks and offers the update', async () => {
    serverBuild.value = 'bbbbbbbb22222222';
    m.check.mockResolvedValue('stale');
    render(<UpdateRow />);
    expect(screen.getByRole('button', { name: /Your app is older than the server \(build aaaaaaaa vs bbbbbbbb\)/ })).toBeTruthy();
    expect(screen.getByText('Tap to update')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /older than the server/ }));
    await waitFor(() => expect(m.check).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: /older than the server/ })).toBeTruthy(); // still the precise state: the tap now applies
  });

  it('an announced build equal to ours says nothing', () => {
    serverBuild.value = 'aaaaaaaa11111111';
    render(<UpdateRow />);
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeTruthy();
  });

  it('speaks Russian and Ukrainian', () => {
    setDict({}, 'ru');
    render(<UpdateRow />);
    expect(screen.getByRole('button', { name: 'Проверить обновления' })).toBeTruthy();
    cleanup();
    setDict({}, 'uk');
    render(<UpdateRow />);
    expect(screen.getByRole('button', { name: 'Перевірити оновлення' })).toBeTruthy();
  });
});
