/**
 * Call details (ADR-009): running aggregates over `getStats()` samples of ONE call and the small summary built from them.
 * Everything here is LOCAL: the summary is sealed into a device-local store (features/calls/infostore.ts) and shown in the call card;
 * it is never sent anywhere. O(1) memory: counters and min/max/sums, no per-sample arrays.
 * The summary only holds whitelisted, enumerated or numeric facts: candidate TYPES, protocol words, codec names, cipher names, numbers.
 * Never: IP addresses, ports, candidate strings, SDP, fingerprints, names, user ids or the call id (`sanitizeSummary` enforces the shapes).
 */
import type { CallRec } from './calllog';

type Stat = Record<string, unknown>;
export interface StatsReport {
  forEach(cb: (v: Stat) => void): void;
}

const CAND_TYPES = new Set(['host', 'srflx', 'prflx', 'relay']);
const PROTOS = new Set(['udp', 'tcp', 'tls']);
const FALLBACKS = new Set(['agreed', 'refused', 'noreply', 'connected', 'failed']);
/** Codec / cipher words: letters, digits, `_ - .`; no colons or slashes, so an address or a path can never pass. */
const WORD = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;
const END_TOKEN = /^[a-z][a-z0-9_-]{0,23}$/;
const ADDRESS_LIKE = /(?:\d{1,3}\.){3}\d{1,3}|:/;

export interface RttStats {
  min: number;
  avg: number;
  max: number;
  last: number;
}
export type Enc = 'yes' | 'unconfirmed' | 'none';
export interface CallSummary {
  v: 1;
  /** ms epoch the call ended (or the summary was taken, for a live call). */
  at: number;
  video: boolean;
  outgoing: boolean;
  /** Seconds of connected time. */
  dur: number;
  /** Enumerated diagnostics end reason (hangup, no-relay, ...), null while the call runs. */
  end: string | null;
  connected: boolean;
  /** `yes`: the encrypted channel came up and its certificate matched the signed signalling. `none`: never connected. */
  enc: Enc;
  path: 'relay' | 'direct' | null;
  proto: 'udp' | 'tcp' | 'tls' | null;
  local: string | null;
  remote: string | null;
  fb: string | null;
  rtt: RttStats | null;
  jit: number | null;
  loss: number | null;
  ca: string | null;
  cv: string | null;
  inKbps: number | null;
  outKbps: number | null;
  res: string | null;
  fps: number | null;
  dtls: string | null;
  cipher: string | null;
  srtp: string | null;
  pinned: boolean;
  restarts: number;
  connMs: number | null;
  mediaMs: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const nonNeg = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
};
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** `audio/opus` -> `opus`, `video/VP8` -> `VP8`. Anything that is not a plain word becomes null. */
export function codecName(mime: unknown): string | null {
  if (typeof mime !== 'string') return null;
  const w = mime.slice(mime.indexOf('/') + 1);
  return WORD.test(w) && !ADDRESS_LIKE.test(w) ? w : null;
}
function wordOf(v: unknown): string | null {
  return typeof v === 'string' && WORD.test(v) && !ADDRESS_LIKE.test(v) ? v : null;
}
/** Chrome reports the DTLS version as a hex code ("FEFD" = DTLS 1.2); other browsers may leave it out. */
export function dtlsVersion(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m: Record<string, string> = { FEFF: 'DTLS 1.0', FEFD: 'DTLS 1.2', FEFC: 'DTLS 1.3' };
  const u = v.toUpperCase();
  if (m[u]) return m[u]!;
  return /^DTLS 1\.[0-3]$/i.test(v) ? v.toUpperCase() : null;
}

export type Quality = 'excellent' | 'good' | 'fair' | 'poor';
/** One plain word from the average round trip (ms) and the loss (%): the worse of the two wins. null: nothing measured. */
export function quality(rttMs: number | null, lossPct: number | null): Quality | null {
  const rank = (v: number | null, lim: readonly [number, number, number]): number => (v === null ? -1 : v <= lim[0] ? 0 : v <= lim[1] ? 1 : v <= lim[2] ? 2 : 3);
  const r = Math.max(rank(rttMs, [80, 150, 300]), rank(lossPct, [1, 3, 8]));
  return r < 0 ? null : (['excellent', 'good', 'fair', 'poor'] as const)[r]!;
}

/** The running aggregates of one call. */
export class StatsAgg {
  private n = 0;
  private rMin = Infinity;
  private rMax = -Infinity;
  private rSum = 0;
  private rLast: number | null = null;
  private rttN = 0;
  private jMax: number | null = null;
  private lost = 0;
  private recv = 0;
  private inPrev: number | null = null;
  private outPrev: number | null = null;
  private inTot = 0;
  private outTot = 0;
  private t0 = 0;
  private t1 = 0;
  private ca: string | null = null;
  private cv: string | null = null;
  private w = 0;
  private h = 0;
  private fps: number | null = null;
  private dtls: string | null = null;
  private cipher: string | null = null;
  private srtp: string | null = null;
  private local: string | null = null;
  private remote: string | null = null;
  private proto: CallSummary['proto'] = null;

  /** Feeds one `getStats()` report taken at `now` (ms). Odd or missing fields are skipped, never thrown on. */
  add(report: StatsReport, now: number): void {
    const byId = new Map<string, Stat>();
    const pairs: Stat[] = [];
    const inb: Stat[] = [];
    const outb: Stat[] = [];
    const remoteIn: Stat[] = [];
    let transport: Stat | undefined;
    let selected: string | null = null;
    report.forEach((r) => {
      if (typeof r.id === 'string') byId.set(r.id, r);
      switch (r.type) {
        case 'inbound-rtp':
          inb.push(r);
          break;
        case 'outbound-rtp':
          outb.push(r);
          break;
        case 'remote-inbound-rtp':
          remoteIn.push(r);
          break;
        case 'candidate-pair':
          pairs.push(r);
          break;
        case 'transport':
          transport ??= r;
          if (typeof r.selectedCandidatePairId === 'string') selected = r.selectedCandidatePairId;
          break;
      }
    });
    this.n++;
    if (this.n === 1) this.t0 = now;
    this.t1 = now;

    const pair = (selected ? byId.get(selected) : undefined) ?? pairs.find((x) => x.selected === true || (x.nominated === true && x.state === 'succeeded'));
    // 0 is "no STUN response yet", not a measurement
    const pos = (v: unknown): number | null => {
      const n = nonNeg(v);
      return n !== null && n > 0 ? n : null;
    };
    let rtt = pair ? pos(pair.currentRoundTripTime) : null;
    if (rtt === null) {
      for (const r of remoteIn) {
        const v = pos(r.roundTripTime);
        if (v !== null) rtt = v;
      }
    }
    if (rtt !== null) {
      const ms = Math.round(rtt * 1000);
      this.rMin = Math.min(this.rMin, ms);
      this.rMax = Math.max(this.rMax, ms);
      this.rSum += ms;
      this.rttN++;
      this.rLast = ms;
    }
    if (pair) {
      const lc = byId.get(String(pair.localCandidateId));
      const rc = byId.get(String(pair.remoteCandidateId));
      const ty = (c: Stat | undefined): string | null => (typeof c?.candidateType === 'string' && CAND_TYPES.has(c.candidateType) ? c.candidateType : null);
      this.local = ty(lc) ?? this.local;
      this.remote = ty(rc) ?? this.remote;
      const rp = typeof lc?.relayProtocol === 'string' && PROTOS.has(lc.relayProtocol) ? (lc.relayProtocol as 'udp' | 'tcp' | 'tls') : null;
      const pr = typeof lc?.protocol === 'string' && (lc.protocol === 'udp' || lc.protocol === 'tcp') ? lc.protocol : null;
      this.proto = rp ?? pr ?? this.proto;
    }

    let lost = 0;
    let recv = 0;
    let inBytes = 0;
    let gotIn = false;
    for (const r of inb) {
      lost += nonNeg(r.packetsLost) ?? 0;
      recv += nonNeg(r.packetsReceived) ?? 0;
      const b = nonNeg(r.bytesReceived);
      if (b !== null) {
        inBytes += b;
        gotIn = true;
      }
      const j = nonNeg(r.jitter);
      if (j !== null) this.jMax = Math.max(this.jMax ?? 0, j * 1000);
      const kind = r.kind ?? r.mediaType;
      const c = codecName(byId.get(String(r.codecId))?.mimeType);
      if (kind === 'audio') this.ca = c ?? this.ca;
      else if (kind === 'video') {
        this.cv = c ?? this.cv;
        const fw = nonNeg(r.frameWidth);
        const fh = nonNeg(r.frameHeight);
        if (fw && fh) [this.w, this.h] = [fw, fh];
        this.fps = nonNeg(r.framesPerSecond) ?? this.fps;
      }
    }
    this.lost = Math.max(this.lost, lost);
    this.recv = Math.max(this.recv, recv);
    let outBytes = 0;
    let gotOut = false;
    for (const r of outb) {
      const b = nonNeg(r.bytesSent);
      if (b !== null) {
        outBytes += b;
        gotOut = true;
      }
      const kind = r.kind ?? r.mediaType;
      const c = codecName(byId.get(String(r.codecId))?.mimeType);
      if (kind === 'audio') this.ca ??= c;
      else if (kind === 'video') {
        this.cv ??= c;
        if (!this.w) {
          const fw = nonNeg(r.frameWidth);
          const fh = nonNeg(r.frameHeight);
          if (fw && fh) [this.w, this.h] = [fw, fh];
          this.fps ??= nonNeg(r.framesPerSecond);
        }
      }
    }
    // byte counters: only forward deltas count (a counter that drops, e.g. after a new stream, is a new baseline)
    if (gotIn) {
      if (this.inPrev !== null) this.inTot += Math.max(0, inBytes - this.inPrev);
      this.inPrev = inBytes;
    }
    if (gotOut) {
      if (this.outPrev !== null) this.outTot += Math.max(0, outBytes - this.outPrev);
      this.outPrev = outBytes;
    }

    if (transport) {
      this.cipher = wordOf(transport.dtlsCipher) ?? this.cipher;
      this.srtp = wordOf(transport.srtpCipher) ?? this.srtp;
      this.dtls = dtlsVersion(transport.tlsVersion ?? transport.dtlsVersion) ?? this.dtls;
    }
  }

  /** Samples taken so far. */
  get samples(): number {
    return this.n;
  }

  /** The measured part of a summary (the manager adds timing, end reason and the pin check). */
  snapshot(): Pick<CallSummary, 'path' | 'proto' | 'local' | 'remote' | 'rtt' | 'jit' | 'loss' | 'ca' | 'cv' | 'inKbps' | 'outKbps' | 'res' | 'fps' | 'dtls' | 'cipher' | 'srtp'> {
    const secs = (this.t1 - this.t0) / 1000;
    const kbps = (bytes: number): number | null => (secs >= 1 && this.n > 1 ? Math.round((bytes * 8) / secs / 1000) : null);
    const total = this.lost + this.recv;
    const timed = this.rLast !== null;
    const path = this.local === 'relay' || this.remote === 'relay' ? 'relay' : this.local && this.remote ? 'direct' : null;
    return {
      path,
      proto: this.proto,
      local: this.local,
      remote: this.remote,
      rtt: timed ? { min: this.rMin, avg: Math.round(this.rSum / Math.max(1, this.rttN)), max: this.rMax, last: this.rLast! } : null,
      jit: this.jMax === null ? null : round1(this.jMax),
      loss: total > 0 ? round1((this.lost / total) * 100) : null,
      ca: this.ca,
      cv: this.cv,
      inKbps: this.inPrev === null ? null : kbps(this.inTot),
      outKbps: this.outPrev === null ? null : kbps(this.outTot),
      res: this.w && this.h ? `${this.w}x${this.h}` : null,
      fps: this.fps === null ? null : Math.round(this.fps),
      dtls: this.dtls,
      cipher: this.cipher,
      srtp: this.srtp,
    };
  }
}

/** What the manager knows about the call besides the statistics. */
export interface SummaryMeta {
  now: number;
  video: boolean;
  outgoing: boolean;
  /** ms epoch when media first flowed, null when the call never connected. */
  startedAt: number | null;
  end: string | null;
  pinned: boolean;
  restarts: number;
  connMs: number | null;
  rec: CallRec | undefined;
}

export function buildSummary(agg: StatsAgg, m: SummaryMeta): CallSummary {
  const connected = m.startedAt !== null;
  const snap = agg.snapshot();
  const fb = m.rec?.r.fallback ?? null;
  return {
    v: 1,
    at: m.now,
    video: m.video,
    outgoing: m.outgoing,
    dur: connected ? Math.max(0, Math.round((m.now - m.startedAt!) / 1000)) : 0,
    end: m.end,
    connected,
    enc: !connected ? 'none' : m.pinned ? 'yes' : 'unconfirmed',
    ...snap,
    // the recorder has the selected pair from its first-media poll even when the aggregator sampled none yet
    path: snap.path ?? (m.rec?.r.pair && m.rec.r.pair.local !== '?' && m.rec.r.pair.remote !== '?' ? (m.rec.r.pair.local === 'relay' || m.rec.r.pair.remote === 'relay' ? 'relay' : 'direct') : null),
    fb: fb && FALLBACKS.has(fb) ? fb : null,
    pinned: m.pinned,
    restarts: Math.max(0, Math.min(99, Math.trunc(m.restarts))),
    connMs: m.connMs === null ? null : Math.max(0, Math.round(m.connMs)),
    mediaMs: m.rec?.r.firstByteMs ?? null,
  };
}

// ---- reading a summary back from the store ---------------------------------------------------------------------------

const oneOf = <T extends string>(v: unknown, set: ReadonlySet<string>): T | null => (typeof v === 'string' && set.has(v) ? (v as T) : null);
const int = (v: unknown, max: number): number | null => {
  const n = nonNeg(v);
  return n === null ? null : Math.min(max, Math.round(n));
};

/** Rebuilds a summary from untrusted JSON, field by field: unknown keys are dropped and every value is re-checked (no address-like text survives). */
export function sanitizeSummary(o: unknown): CallSummary | null {
  if (typeof o !== 'object' || o === null) return null;
  const r = o as Record<string, unknown>;
  if (r.v !== 1) return null;
  const rt = typeof r.rtt === 'object' && r.rtt !== null ? (r.rtt as Record<string, unknown>) : null;
  const rtt: RttStats | null = rt && [rt.min, rt.avg, rt.max, rt.last].every((x) => nonNeg(x) !== null) ? { min: int(rt.min, 60_000)!, avg: int(rt.avg, 60_000)!, max: int(rt.max, 60_000)!, last: int(rt.last, 60_000)! } : null;
  const enc = r.enc === 'yes' || r.enc === 'unconfirmed' || r.enc === 'none' ? r.enc : 'none';
  const res = typeof r.res === 'string' && /^\d{2,5}x\d{2,5}$/.test(r.res) ? r.res : null;
  const loss = nonNeg(r.loss);
  const jit = nonNeg(r.jit);
  return {
    v: 1,
    at: int(r.at, 8.64e15) ?? 0,
    video: r.video === true,
    outgoing: r.outgoing === true,
    dur: int(r.dur, 86_400 * 7) ?? 0,
    end: typeof r.end === 'string' && END_TOKEN.test(r.end) ? r.end : null,
    connected: r.connected === true,
    enc,
    path: r.path === 'relay' || r.path === 'direct' ? r.path : null,
    proto: oneOf(r.proto, PROTOS),
    local: oneOf(r.local, CAND_TYPES),
    remote: oneOf(r.remote, CAND_TYPES),
    fb: oneOf(r.fb, FALLBACKS),
    rtt,
    jit: jit === null ? null : round1(Math.min(jit, 60_000)),
    loss: loss === null ? null : round1(Math.min(loss, 100)),
    ca: wordOf(r.ca),
    cv: wordOf(r.cv),
    inKbps: int(r.inKbps, 100_000),
    outKbps: int(r.outKbps, 100_000),
    res,
    fps: int(r.fps, 240),
    dtls: typeof r.dtls === 'string' && /^DTLS 1\.[0-3]$/.test(r.dtls) ? r.dtls : null,
    cipher: wordOf(r.cipher),
    srtp: wordOf(r.srtp),
    pinned: r.pinned === true,
    restarts: int(r.restarts, 99) ?? 0,
    connMs: int(r.connMs, 3_600_000),
    mediaMs: int(r.mediaMs, 3_600_000),
  };
}
