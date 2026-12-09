import { act, cleanup, fireEvent, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import { registerBusy } from '../../pwa/busy';
import { drawerOpen } from '../../app/drawer';
import { updateReady, updateStale } from '../../pwa/register';
import { initOverlays, openOverlay, OverlayHost, overlays } from '../../ui/overlays';
import { render } from '@testing-library/preact';
import { QUIET_MS, REMIND_MS, resetPrompts } from './UpdateDialog';
import { watchUpdate } from './UpdateBar';

const applied = vi.fn();
vi.mock('../../pwa/register', async () => {
  const { signal } = await import('@preact/signals');
  return { updateReady: signal(false), updateStale: signal(false), applyUpdate: () => Promise.resolve((applied(), 'started')) };
});

let busy = false;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  setDict({}, 'en');
  busy = false;
  history.replaceState({ depth: 0 }, '', '/');
});
registerBusy(() => busy);
watchUpdate();
registerBusy(() => overlays.peek().length > 0); // as in notifications/index.ts
initOverlays();
afterEach(() => {
  resetPrompts();
  cleanup();
  act(() => {
    updateReady.value = false;
    updateStale.value = false;
    drawerOpen.value = false;
    overlays.value = [];
  });
  applied.mockClear();
  vi.useRealTimers();
});

const ready = async () => {
  act(() => void (updateReady.value = true));
  await act(async () => {
    await vi.dynamicImportSettled(); // the card is a lazy chunk
  });
};
const tick = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
});

describe('update card', () => {
  it('shows "Update and reload / Later" when a version waits at a calm moment; the primary button applies it', async () => {
    render(<OverlayHost />);
    await ready();
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
    expect(screen.getByText('A new version is ready. Reload now?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update and reload' }));
    expect(applied).toHaveBeenCalledOnce();
  });

  it('also asks when the server has a newer build but the worker would not move (stale cache): the same card, the same button', async () => {
    render(<OverlayHost />);
    act(() => void (updateStale.value = true));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update and reload' }));
    expect(applied).toHaveBeenCalledOnce();
  });

  it('is not shown during a call (busy), and appears when the call ends', async () => {
    render(<OverlayHost />);
    busy = true;
    await ready();
    await tick(((20_000)));
    expect(screen.queryByRole('dialog')).toBeNull();
    busy = false;
    await tick(((4_000)));
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
  });

  it('"Later" closes it and it does not nag before REMIND_MS, then asks again', async () => {
    render(<OverlayHost />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    await tick(((REMIND_MS - 5_000)));
    expect(screen.queryByRole('dialog')).toBeNull();
    await tick(((10_000)));
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
  });

  it('does not cover the side menu (its own "Check for updates" item is there), and comes when it closes', async () => {
    render(<OverlayHost />);
    act(() => void (drawerOpen.value = true));
    await ready();
    await tick(10_000);
    expect(screen.queryByRole('dialog', { name: 'Update available' })).toBeNull();
    act(() => void (drawerOpen.value = false));
    await tick(4_000);
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
  });

  it('waits for a calm moment while a media viewer / picker layer is open', async () => {
    render(<OverlayHost />);
    act(() => void openOverlay({ id: 'viewer', label: 'Viewer', render: () => <p>photo</p> }));
    await ready();
    await tick(10_000);
    expect(screen.queryByRole('dialog', { name: 'Update available' })).toBeNull();
    act(() => void (overlays.value = []));
    await tick(4_000);
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
  });

  it('is postponed by typing and by a focused non-empty field', async () => {
    render(<OverlayHost />);
    const ta = document.createElement('textarea');
    document.body.append(ta);
    ta.value = 'half a sentence';
    ta.focus();
    await ready();
    await tick(20_000);
    expect(screen.queryByRole('dialog')).toBeNull(); // non-empty focused composer
    ta.value = '';
    fireEvent.keyDown(document.body);
    await tick(QUIET_MS - 1_000);
    expect(screen.queryByRole('dialog')).toBeNull(); // typed a moment ago
    await tick(4_000);
    expect(screen.getByRole('dialog', { name: 'Update available' })).toBeTruthy();
    ta.remove();
  });

  it('speaks the UI language', async () => {
    setDict({}, 'ru');
    render(<OverlayHost />);
    await ready();
    expect(screen.getByRole('button', { name: 'Обновить и перезагрузить' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Позже' })).toBeTruthy();
  });
});
