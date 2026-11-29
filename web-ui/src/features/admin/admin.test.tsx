import { render, screen, waitFor } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Admin } from './Admin';

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({ me: { userId: 'me', fingerprint: 'ab'.repeat(16) } } as unknown as Engine);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = url.includes('registration')
        ? { mode: 'invite' }
        : {
            users: [
              { id: 'me', role: 'admin' },
              { id: 'u-active', role: 'user', label: 'Active One' },
              { id: 'u-off', role: 'user', label: 'Off One', disabledAt: '2026-01-01' },
              { id: 'u-del', role: 'user', label: 'Gone One', disabledAt: '2026-01-02', deletedAt: '2026-01-02' },
            ],
          };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }),
  );
});

describe('Admin users', () => {
  it('a deleted user is labelled "Deleted" and has no enable/disable toggle; others keep theirs', async () => {
    render(<Admin />);
    await waitFor(() => expect(screen.getByText('Gone One')).toBeTruthy());
    const row = (name: string) => screen.getByText(name).closest('li')!;
    expect(row('Gone One').textContent).toContain('Deleted');
    expect(row('Gone One').textContent).not.toContain('Disabled');
    expect(row('Gone One').querySelector('button')).toBeNull();
    expect(row('Off One').textContent).toContain('Disabled');
    expect(row('Off One').querySelector('button')!.textContent).toBe('Enable');
    expect(row('Active One').querySelector('button')!.textContent).toBe('Disable');
  });
});
