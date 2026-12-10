import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { fallbackEnabled, iceMode } from '../../calls/rtc';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { DirectToggle } from './DirectToggle';
import { callsAvailable, directOnly } from './host';

describe('Settings > Calls: one choice of three', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    callsAvailable.value = true;
    directOnly.value = false;
  });

  it('defaults to "through the server, then directly" and saves each choice into the two stored switches', () => {
    setDict(en, 'en');
    callsAvailable.value = true;
    directOnly.value = false;
    render(<DirectToggle />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, true, false]);
    expect(iceMode()).toBe('relay');
    expect(fallbackEnabled()).toBe(true);

    fireEvent.click(radios[0]!); // server only
    expect(iceMode()).toBe('relay');
    expect(fallbackEnabled()).toBe(false);
    expect((screen.getAllByRole('radio') as HTMLInputElement[]).map((r) => r.checked)).toEqual([true, false, false]);

    fireEvent.click(radios[2]!); // directly
    expect(iceMode()).toBe('all');
    expect((screen.getAllByRole('radio') as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, false, true]);

    fireEvent.click(radios[1]!);
    expect(iceMode()).toBe('relay');
    expect(fallbackEnabled()).toBe(true);
  });

  it('reads the saved state, and says one plain line on a STUN-only server', () => {
    setDict(en, 'en');
    localStorage.setItem('calls.direct', '1');
    const r = render(<DirectToggle />);
    expect((screen.getAllByRole('radio') as HTMLInputElement[]).map((x) => x.checked)).toEqual([false, false, true]);
    r.unmount();
    directOnly.value = true;
    const r2 = render(<DirectToggle />);
    expect(r2.container.querySelector('input')).toBeNull();
    expect(r2.container.textContent).toContain('see your IP address');
  });
});
