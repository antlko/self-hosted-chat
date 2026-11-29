import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OtherTab } from './Unlock';

setDict(en, 'en');
afterEach(() => vi.unstubAllGlobals());

describe('OtherTab "Use here"', () => {
  it('takes the account over through the engine (disabled while working) and never reloads the page', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...location, reload });
    let finish: () => void = () => undefined;
    const takeOver = vi.fn(() => new Promise<void>((r) => (finish = r)));
    setEngineForTests({ takeOver } as unknown as Engine);
    render(<OtherTab />);
    const btn = screen.getByRole('button', { name: 'Use here' }) as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(takeOver).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(btn.disabled).toBe(true));
    finish();
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect(reload).not.toHaveBeenCalled();
  });

  it('re-enables the button when the takeover is refused', async () => {
    setEngineForTests({ takeOver: vi.fn().mockRejectedValue(new Error('x')) } as unknown as Engine);
    render(<OtherTab />);
    const btn = screen.getByRole('button', { name: 'Use here' }) as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(false));
  });

  it('offers no button without Web Locks', () => {
    render(<OtherTab unsupported />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
