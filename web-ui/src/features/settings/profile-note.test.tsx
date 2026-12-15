import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../../app/toast', () => ({ toast }));

import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { ph } from '../profile/strings';
import { Settings } from './Settings';

beforeEach(() => {
  setDict(en, 'en');
  toast.mockClear();
  setEngineForTests({ me: { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) }, getProfile: async () => ({ name: '' }), getShowPresence: async () => true, listInvites: async () => [], appLockEnabled: false } as unknown as Engine);
});
afterEach(cleanup);

describe('Settings: profile card', () => {
  it('has no visible "who sees my photo" line; the explanation is behind an info button (toast + accessible name)', () => {
    render(<Settings />);
    expect(document.querySelector('.profile-note')).toBeNull();
    expect(screen.queryByText(ph('visible'))).toBeNull();
    const b = screen.getByTestId('settings-photo-info');
    expect(b.getAttribute('aria-label')).toBe(ph('visible'));
    fireEvent.click(b);
    expect(toast).toHaveBeenCalledWith(ph('visible'));
  });
});
