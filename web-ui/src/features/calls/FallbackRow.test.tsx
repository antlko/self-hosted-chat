import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setDirectConnection } from '../../calls/rtc';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { FallbackRow } from './FallbackRow';
import { callsAvailable, directOnly } from './host';

describe('Settings row', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    callsAvailable.value = true;
    directOnly.value = false;
  });

  it('shows the switch (on by default) with the hint, saves "0" when switched off, and hides in STUN-only mode or when Direct is on', async () => {
    setDict(en, 'en');
    callsAvailable.value = true;
    directOnly.value = false;
    const r = render(<FallbackRow />);
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(r.container.textContent).toContain('about 12 seconds');
    expect(r.container.textContent).toContain('will see your IP address');
    fireEvent.click(box);
    expect(localStorage.getItem('calls.fallback')).toBe('0');
    setDirectConnection(true); // direct from the start: nothing left to decide
    await vi.waitFor(() => expect(r.container.querySelector('input')).toBeNull());
    setDirectConnection(false);
    await vi.waitFor(() => expect(r.container.querySelector('input')).not.toBeNull());
    directOnly.value = true;
    await vi.waitFor(() => expect(r.container.querySelector('input')).toBeNull());
  });
});
