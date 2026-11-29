import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ turnCredentials: vi.fn() }));
vi.mock('../../app/state', () => ({ engine: { turnCredentials: h.turnCredentials } }));

import { callsAvailable, directOnly, probeTurn, turnProvider } from './host';

const flush = () => new Promise((r) => setTimeout(r, 0));
const api = (status: number) => Object.assign(new Error('x'), { status });

beforeEach(() => {
  h.turnCredentials.mockReset();
  callsAvailable.value = true;
  turnProvider.unavailable = false;
  directOnly.value = false;
});

describe('probeTurn (server without TURN / unreachable server)', () => {
  it('hides the call buttons when /api/turn answers 404 (turn_disabled)', async () => {
    h.turnCredentials.mockRejectedValue(api(404));
    probeTurn();
    await flush();
    expect(callsAvailable.value).toBe(false);
  });
  it('keeps the buttons on a network error or a 5xx (transient), without an unhandled rejection', async () => {
    h.turnCredentials.mockRejectedValue(api(0));
    probeTurn();
    await flush();
    expect(callsAvailable.value).toBe(true);
    h.turnCredentials.mockRejectedValue(api(503));
    probeTurn();
    await flush();
    expect(callsAvailable.value).toBe(true);
  });
  it('keeps the buttons when credentials are issued', async () => {
    h.turnCredentials.mockResolvedValue({ username: 'u', password: 'p', ttl: 3600, urls: ['turn:x'] });
    probeTurn();
    await flush();
    expect(callsAvailable.value).toBe(true);
  });
  it('keeps the buttons in STUN-only mode and records that the mode is direct', async () => {
    h.turnCredentials.mockResolvedValue({ username: '', password: '', ttl: 3600, urls: ['stun:s:3478'], direct: true });
    await turnProvider.get(true); // the provider caches credentials across tests
    probeTurn();
    await flush();
    expect(callsAvailable.value).toBe(true);
    expect(directOnly.value).toBe(true);
    h.turnCredentials.mockResolvedValue({ username: 'u', password: 'p', ttl: 3600, urls: ['turn:x'] });
    await turnProvider.get(true);
    expect(directOnly.value).toBe(false);
  });
});
