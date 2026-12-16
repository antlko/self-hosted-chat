import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { AdminScreen } from './AdminScreen';
import { Registration } from './Registration';
import type { Stats } from './api';

const totals = { requests: 120, resp2xx: 100, resp4xx: 18, resp5xx: 2, httpBytesIn: 2048, httpBytesOut: 4096, rateLimited: 3, failedLogins: 4, registrations: 1, messages: 55, dms: 6, wsConnects: 9, wsBytesIn: 1000, wsBytesOut: 3000 };
const sample = (t: number, online: number) => ({ t, d: { ...totals, messages: online }, online, heapBytes: 10_000_000 + online * 1000, cpuPct: online, goroutines: 40 + online });
const stats: Stats = {
  now: '2026-12-16T10:00:00Z',
  startedAt: '2026-12-15T10:00:00Z',
  uptimeSec: 90061,
  build: { version: 'v9.9.9', web: 'abcdef0123456789', go: 'go1.25', os: 'linux', arch: 'amd64' },
  process: { heapBytes: 12_000_000, sysBytes: 30_000_000, rssBytes: 52_428_800, goroutines: 77, cpuPct: 3.5, gcCount: 4 },
  host: { cpus: 4, load: [0.1, 0.2, 0.3], memTotal: 8 * 1024 ** 3, memAvailable: 4 * 1024 ** 3 },
  db: { sizeBytes: 5 << 20, poolInUse: 1, poolTotal: 3, poolMax: 10, pingMs: 2 },
  storage: { mediaBytes: 3 << 20, mediaFiles: 12, bigFiles: 0, diskTotal: 100 * 1024 ** 3, diskFree: 40 * 1024 ** 3 },
  counts: { total: 7, active: 5, disabled: 1, deleted: 1, admins: 1, seenToday: 3, seenWeek: 4, newWeek: 2, chats: 9, messagesStored: 1234, sessions: 6, pushSubscriptions: 2, queuedToDevice: 8, invitesRegistration: 1, invitesChat: 3 },
  online: { connections: 4, users: 3 },
  traffic: totals,
  rates: { minute: { ...totals, messages: 11 }, hour: totals, day: totals },
  retention: { lastRunAt: null },
  calls: { mode: 'stun' },
  series: { minutes: [sample(1, 1), sample(2, 3), sample(3, 2)], hours: [sample(1, 2), sample(2, 4)] },
};

function fetchMock(extra?: (method: string, url: string, body: unknown) => { ok: boolean; status: number; body?: unknown } | undefined) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const o = extra?.(method, url, body);
    if (o) return { ok: o.ok, status: o.status, text: async () => (o.body === undefined ? '' : JSON.stringify(o.body)) };
    const b = method === 'PUT' && url.includes('registration') ? body : url.includes('stats') ? stats : url.includes('registration') ? { mode: 'invite' } : { users: [{ id: 'me', role: 'admin' }, { id: 'u1', role: 'user', label: 'Bob', lastSeenDay: '2026-12-15' }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(b) };
  });
  vi.stubGlobal('fetch', f);
  return calls;
}

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({ me: { userId: 'me', role: 'admin', fingerprint: 'ab'.repeat(16) } } as unknown as Engine);
});
afterEach(() => vi.unstubAllGlobals());

describe('Registration mode (regression: "tabs do nothing")', () => {
  it('uses the shared Segmented control (the styled .sseg, not the unloaded .segmented) and a click moves the selection and sends the PUT', async () => {
    const calls = fetchMock();
    const { container } = render(<Registration />);
    await waitFor(() => expect(calls.some((c) => c.url.includes('registration'))).toBe(true));
    expect(container.querySelector('.segmented')).toBeNull();
    expect(container.querySelector('.sseg[role="radiogroup"]')).toBeTruthy();
    const radio = (name: string) => screen.getByRole('radio', { name });
    expect(radio('By invite').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio('Open'));
    expect(radio('Open').getAttribute('aria-checked')).toBe('true'); // optimistic
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ mode: 'open' }));
    expect(calls.find((c) => c.method === 'PUT')?.url).toBe('/api/admin/registration');
    expect(radio('By invite').getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(toasts.value.some((x) => x.text === 'Saved')).toBe(true)); // visible confirmation
  });

  it('a failed request moves the selection back and shows the error toast', async () => {
    fetchMock((m) => (m === 'PUT' ? { ok: false, status: 500 } : undefined));
    render(<Registration />);
    await waitFor(() => expect(screen.getByRole('radio', { name: 'By invite' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('radio', { name: 'Closed' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'By invite' }).getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByRole('radio', { name: 'Closed' }).getAttribute('aria-checked')).toBe('false');
    expect(toasts.value.length).toBeGreaterThan(0);
  });
});

describe('AdminScreen', () => {
  it('renders nothing for a non-admin', () => {
    setEngineForTests({ me: { userId: 'me', role: 'user', fingerprint: 'ab'.repeat(16) } } as unknown as Engine);
    fetchMock();
    const { container } = render(<AdminScreen />);
    expect(container.textContent).toBe('');
  });

  it('shows the overview tiles, sparklines and sections, then switches to Users and Registration', async () => {
    const calls = fetchMock();
    const { container } = render(<AdminScreen />);
    await waitFor(() => expect(screen.getByText('Online now')).toBeTruthy());
    expect(calls[0]!.url).toBe('/api/admin/stats');
    expect(container.querySelectorAll('svg.ad-spark').length).toBeGreaterThanOrEqual(6);
    const text = container.textContent!;
    for (const s of ['v9.9.9', 'STUN only', '1d 1h', 'Pending key messages', 'Push subscriptions', 'Retention job', 'Database size']) expect(text).toContain(s);
    expect(text).toContain('50 MB'); // RSS
    fireEvent.click(screen.getByRole('radio', { name: 'Users' }));
    await waitFor(() => expect(screen.getByText('Bob')).toBeTruthy());
    fireEvent.input(screen.getByLabelText('Search users'), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.getByText('Nobody found')).toBeTruthy());
    fireEvent.click(screen.getByRole('radio', { name: 'Registration' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'By invite' })).toBeTruthy());
  });

  it('a failing stats request shows an error with Retry, and Retry loads the data', async () => {
    let fail = true;
    fetchMock((_m, url) => (url.includes('stats') && fail ? { ok: false, status: 500 } : undefined));
    render(<AdminScreen />);
    await waitFor(() => expect(screen.getByText('Could not load the statistics')).toBeTruthy());
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Online now')).toBeTruthy());
  });

  it('polls every 5 s while visible and stops while the page is hidden', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const calls = fetchMock();
      render(<AdminScreen />);
      const n = () => calls.filter((c) => c.url.includes('stats')).length;
      await vi.waitFor(() => expect(n()).toBe(1));
      await vi.advanceTimersByTimeAsync(5000);
      expect(n()).toBe(2);
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(20000);
      expect(n()).toBe(2);
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => expect(n()).toBe(3));
    } finally {
      vi.useRealTimers();
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    }
  });
});
