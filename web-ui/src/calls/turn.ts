import type { TurnCreds } from './types';

/** `stun:host:port` / `stuns:host:port` (host name, IPv4 or [IPv6]); no query, no credentials. */
const STUN_URL = /^stuns?:(?:[A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\]):(\d{1,5})$/;
/** The optional `stun` field of /api/turn: at most 2 valid entries, anything else is dropped (old servers do not send it). */
export function cleanStun(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 2) return [];
  const out: string[] = [];
  for (const u of v) {
    if (typeof u !== 'string' || u.length > 300) continue;
    const m = STUN_URL.exec(u);
    const port = m ? Number(m[1]) : 0;
    if (m && port >= 1 && port <= 65535) out.push(u);
  }
  return out;
}

/**
 * TURN credential cache. REST credentials live `ttl` seconds; they are reused until 25 % of the lifetime remains, then fetched again.
 * `unavailable` becomes true only when the server says TURN is not configured (404), never for transient errors.
 */
export class TurnProvider {
  private creds: { c: TurnCreds; expiresAt: number } | null = null;
  private inflight: Promise<TurnCreds> | null = null;
  unavailable = false;

  constructor(
    private readonly fetchCreds: () => Promise<TurnCreds>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Cached creds with more than 25 % of their lifetime left, else fresh ones. `force` always refetches. */
  async get(force = false): Promise<TurnCreds> {
    const c = this.creds;
    if (!force && c && c.expiresAt - this.now() > c.c.ttl * 250) return c.c;
    this.inflight ??= this.fetchCreds()
      .then((raw) => {
        const stun = cleanStun((raw as { stun?: unknown }).stun);
        const { stun: _drop, ...rest } = raw;
        void _drop;
        const n: TurnCreds = stun.length ? { ...rest, stun } : rest;
        this.unavailable = false;
        this.creds = { c: n, expiresAt: this.now() + n.ttl * 1000 };
        return n;
      })
      .catch((e: unknown) => {
        if ((e as { status?: number } | null)?.status === 404) this.unavailable = true;
        throw e;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  /** Milliseconds until the current credentials should be replaced (50 % of the ttl), min 5 s. */
  nextRefreshIn(): number {
    const c = this.creds;
    if (!c) return 0;
    return Math.max(5000, c.expiresAt - this.now() - c.c.ttl * 500);
  }
}
