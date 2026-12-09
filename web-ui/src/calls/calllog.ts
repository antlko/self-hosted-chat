/**
 * Local call diagnostics (ADR-006 "Diagnostics"): an in-memory ring buffer of the last 5 calls. Never persisted, never sent anywhere.
 * Only whitelisted facts are stored (times relative to the call start, state names, signal types and counts, ICE URL kinds without
 * the host, error codes, candidate TYPES, relay protocol, RTT). Never: IP addresses, client ports, candidate strings, SDP, names,
 * user ids or the call id. Every free-form input is reduced to a small enumerated token before it is stored.
 */
const MAX_CALLS = 5;
const MAX_EVENTS = 150;
const MAX_ERRORS = 20;

export interface CallEvent {
  at: number;
  k: string;
  v: string;
}
export interface CallRecord {
  outgoing: boolean;
  video: boolean;
  /** `chrome/139` style: family and major version only. */
  browser: string;
  /** `navigator.connection` type/effectiveType, when the browser has it. */
  network: string;
  /** `relay` | `all` | `stun` */
  mode: string;
  /** ICE URL kinds: `turns:tcp:443` (scheme, transport, port; the host is dropped). */
  urls: string[];
  /** Candidate counts by type. */
  cands: Record<string, number>;
  relayAtMs: number | null;
  /** `icecandidateerror` codes only. */
  errors: number[];
  events: CallEvent[];
  tx: Record<string, number>;
  rx: Record<string, number>;
  dups: Record<string, number>;
  pair: { local: string; remote: string; relayProtocol: string | null } | null;
  rttMs: number | null;
  firstByteMs: number | null;
  endMs: number | null;
  end: string | null;
  /** Direct-connection fallback outcome (agreed | refused | noreply | connected | failed); the selected pair types are in `pair`. Never addresses. */
  fallback: string | null;
}

/** Starts with a letter, no dots or colons: an address-like string (1.2.3.4, ::1) can never pass. */
const TOKEN = /^[a-z][a-z0-9_-]{0,23}$/;
/** A value from outside (browser state names, enums) becomes a short lowercase token or `?`. */
function tok(v: unknown): string {
  return typeof v === 'string' && TOKEN.test(v) ? v : '?';
}
const CAND_TYPES = new Set(['host', 'srflx', 'prflx', 'relay']);
const FALLBACK_OUTCOMES = new Set(['agreed', 'refused', 'noreply', 'connected', 'failed']);
const RELAY_PROTOS = new Set(['udp', 'tcp', 'tls']);

/** `turns:turn.example.org:443?transport=tcp` -> `turns:tcp:443`. Anything unparseable becomes `?`. */
export function urlKind(u: unknown): string {
  if (typeof u !== 'string') return '?';
  const m = /^(turns?|stuns?):([^?]*)(?:\?transport=(udp|tcp))?/i.exec(u.trim());
  if (!m) return '?';
  const scheme = m[1]!.toLowerCase();
  const port = /:(\d{1,5})$/.exec(m[2]!)?.[1] ?? (scheme.endsWith('s') ? '5349' : '3478');
  const transport = (m[3] ?? (scheme === 'turns' || scheme === 'stuns' ? 'tcp' : 'udp')).toLowerCase();
  return `${scheme}:${transport}:${port}`;
}

/** `chrome/139`, `firefox/146`, `safari/18`, `edge/139`, `other`. */
export function browserTag(ua: string): string {
  const pick = (re: RegExp): string | null => re.exec(ua)?.[1] ?? null;
  const t: [string, string | null][] = [
    ['edge', pick(/\bEdg(?:e|A|iOS)?\/(\d+)/)],
    ['opera', pick(/\bOPR\/(\d+)/)],
    ['firefox', pick(/\b(?:Firefox|FxiOS)\/(\d+)/)],
    ['chrome', pick(/\b(?:Chrome|CriOS)\/(\d+)/)],
    ['safari', /\bSafari\//.test(ua) ? pick(/\bVersion\/(\d+)/) : null],
  ];
  const hit = t.find((x) => x[1]);
  return hit ? `${hit[0]}/${hit[1]}` : 'other';
}

function networkTag(): string {
  try {
    const c = (navigator as unknown as { connection?: { type?: string; effectiveType?: string } }).connection;
    if (!c) return 'n/a';
    return `${tok(c.type ?? 'n/a')}/${tok(c.effectiveType ?? 'n/a')}`;
  } catch {
    return 'n/a';
  }
}

export interface StatsSummary {
  bytes: number;
  pair: { local: string; remote: string; relayProtocol: string | null } | null;
  rttMs: number | null;
}

/** Reduces a getStats() report to the few enumerated facts the log keeps. */
export function summarizeStats(report: { forEach(cb: (v: Record<string, unknown>) => void): void }): StatsSummary {
  let bytes = 0;
  const byId = new Map<string, Record<string, unknown>>();
  const pairs: Record<string, unknown>[] = [];
  let selected: string | null = null;
  report.forEach((r) => {
    if (typeof r.id === 'string') byId.set(r.id, r);
    if (r.type === 'inbound-rtp' && typeof r.bytesReceived === 'number') bytes += r.bytesReceived;
    else if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') selected = r.selectedCandidatePairId;
    else if (r.type === 'candidate-pair') pairs.push(r);
  });
  const p = (selected ? byId.get(selected) : undefined) ?? pairs.find((x) => x.selected === true || (x.nominated === true && x.state === 'succeeded'));
  if (!p) return { bytes, pair: null, rttMs: null };
  const lc = byId.get(String(p.localCandidateId));
  const rc = byId.get(String(p.remoteCandidateId));
  const ty = (c: Record<string, unknown> | undefined): string => (typeof c?.candidateType === 'string' && CAND_TYPES.has(c.candidateType) ? c.candidateType : '?');
  const rp = typeof lc?.relayProtocol === 'string' && RELAY_PROTOS.has(lc.relayProtocol) ? lc.relayProtocol : null;
  const rtt = typeof p.currentRoundTripTime === 'number' && Number.isFinite(p.currentRoundTripTime) ? Math.round(p.currentRoundTripTime * 1000) : null;
  return { bytes, pair: { local: ty(lc), remote: ty(rc), relayProtocol: rp }, rttMs: rtt };
}

/** The writer of one call's record (all times are relative to the call start). */
export class CallRec {
  constructor(
    readonly r: CallRecord,
    private readonly now: () => number,
    private readonly t0: number,
  ) {}
  private at(): number {
    return Math.max(0, Math.round(this.now() - this.t0));
  }
  private ev(k: string, v: string): void {
    if (this.r.events.length < MAX_EVENTS) this.r.events.push({ at: this.at(), k, v });
  }
  /** A state transition: `kind` is ice | gather | conn | dtls. */
  state(kind: string, v: unknown): void {
    this.ev(tok(kind), tok(v));
  }
  sig(dir: 'tx' | 'rx', type: string): void {
    const m = this.r[dir];
    const t = tok(type);
    m[t] = (m[t] ?? 0) + 1;
    this.ev(dir, t);
  }
  /** A duplicate offer/answer/accept that was recognised and not applied. */
  dup(type: string): void {
    const t = tok(type);
    this.r.dups[t] = (this.r.dups[t] ?? 0) + 1;
  }
  urls(list: readonly unknown[]): void {
    this.r.urls = list.map(urlKind);
  }
  /** A local candidate was gathered: only its TYPE is kept. */
  candidate(c: string): void {
    const t = / typ (\w+)/.exec(c)?.[1];
    const k = t && CAND_TYPES.has(t) ? t : '?';
    this.r.cands[k] = (this.r.cands[k] ?? 0) + 1;
    if (k === 'relay' && this.r.relayAtMs === null) this.r.relayAtMs = this.at();
  }
  iceError(code: unknown): void {
    if (typeof code === 'number' && Number.isFinite(code) && this.r.errors.length < MAX_ERRORS) this.r.errors.push(Math.trunc(code));
  }
  stats(s: StatsSummary): void {
    if (s.pair) this.r.pair = s.pair;
    if (s.rttMs !== null) this.r.rttMs = s.rttMs;
    if (s.bytes > 0 && this.r.firstByteMs === null) this.r.firstByteMs = this.at();
  }
  /** Outcome of the direct-connection fallback: one of a fixed set of words, anything else is dropped. */
  fallback(outcome: string): void {
    if (!FALLBACK_OUTCOMES.has(outcome)) return;
    this.r.fallback = outcome;
    this.ev('fallback', outcome);
  }
  /** `reason` is a short enumerated token (no-relay, ice-failed, dtls-stuck, no-media, timeout, declined, ...). */
  end(reason: string): void {
    if (this.r.end !== null) return;
    this.r.end = tok(reason);
    this.r.endMs = this.at();
  }
  get hasMedia(): boolean {
    return this.r.firstByteMs !== null;
  }
  get relayed(): boolean {
    return this.r.relayAtMs !== null;
  }
}

export class CallLog {
  private calls: CallRecord[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  begin(o: { outgoing: boolean; video: boolean; mode: string }): CallRec {
    let browser = 'other';
    try {
      browser = browserTag(navigator.userAgent);
    } catch {
      /* no navigator */
    }
    const r: CallRecord = {
      outgoing: o.outgoing,
      video: o.video,
      browser,
      network: networkTag(),
      mode: tok(o.mode),
      urls: [],
      cands: {},
      relayAtMs: null,
      errors: [],
      events: [],
      tx: {},
      rx: {},
      dups: {},
      pair: null,
      rttMs: null,
      firstByteMs: null,
      endMs: null,
      end: null,
      fallback: null,
    };
    this.calls.push(r);
    if (this.calls.length > MAX_CALLS) this.calls.shift();
    return new CallRec(r, this.now, this.now());
  }

  /** Newest first. The records are live objects: read them, do not keep them. */
  get recent(): readonly CallRecord[] {
    return [...this.calls].reverse();
  }

  clear(): void {
    this.calls = [];
  }

  /** Plain text for "Copy": safe to paste into a bug report (see the header of this file for what it never contains). */
  formatDiagnostics(): string {
    const out = ['Call diagnostics (kept in memory on this device only; no addresses, ids or names)'];
    const list = this.recent;
    if (!list.length) out.push('No calls since the app was opened.');
    list.forEach((r, i) => {
      out.push('', `Call ${i + 1}: ${r.outgoing ? 'outgoing' : 'incoming'} ${r.video ? 'video' : 'audio'}, end=${r.end ?? 'running'}${r.endMs !== null ? ` at ${r.endMs} ms` : ''}`);
      out.push(`  browser=${r.browser} network=${r.network} ice-mode=${r.mode}`);
      out.push(`  ice urls: ${r.urls.join(', ') || '-'}`);
      out.push(`  candidates: ${Object.entries(r.cands).map(([k, n]) => `${k}x${n}`).join(' ') || 'none'}; relay gathered at ${r.relayAtMs === null ? 'never' : `${r.relayAtMs} ms`}`);
      if (r.errors.length) out.push(`  ice errors (codes): ${r.errors.join(' ')}`);
      out.push(`  selected pair: ${r.pair ? `local ${r.pair.local}${r.pair.relayProtocol ? ` (relay over ${r.pair.relayProtocol})` : ''}, remote ${r.pair.remote}` : 'none'}; rtt ${r.rttMs === null ? 'n/a' : `${r.rttMs} ms`}`);
      if (r.fallback) out.push(`  direct fallback: ${r.fallback}`);
      out.push(`  first inbound media: ${r.firstByteMs === null ? 'never' : `${r.firstByteMs} ms`}`);
      const counts = (m: Record<string, number>): string => Object.entries(m).map(([k, n]) => `${k}x${n}`).join(' ') || '-';
      out.push(`  signals sent: ${counts(r.tx)}`, `  signals received: ${counts(r.rx)}`);
      if (Object.keys(r.dups).length) out.push(`  duplicates ignored: ${counts(r.dups)}`);
      out.push('  timeline:');
      for (const e of r.events) out.push(`    ${String(e.at).padStart(6)} ms  ${e.k} ${e.v}`);
    });
    return out.join('\n');
  }
}

/** The app-wide recorder (in-memory, lazy calls chunk only). */
export const callLog = new CallLog();
export function formatDiagnostics(): string {
  return callLog.formatDiagnostics();
}
export function recentCalls(): readonly CallRecord[] {
  return callLog.recent;
}
