import { describe, expect, it } from 'vitest';
import { StatsAgg, buildSummary, codecName, dtlsVersion, quality, sanitizeSummary, type StatsReport } from './callinfo';

const rep = (rows: Record<string, unknown>[]): StatsReport => ({ forEach: (cb) => rows.forEach(cb) });
const base = (o: { rtt?: number; inB?: number; outB?: number; lost?: number; recv?: number; jitter?: number } = {}): Record<string, unknown>[] => [
  { id: 'T', type: 'transport', selectedCandidatePairId: 'P', dtlsCipher: 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', srtpCipher: 'AES_CM_128_HMAC_SHA1_80', tlsVersion: 'FEFD' },
  { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: o.rtt ?? 0.04 },
  { id: 'L', type: 'local-candidate', candidateType: 'relay', relayProtocol: 'tls', protocol: 'udp', address: '203.0.113.7', port: 54321 },
  { id: 'R', type: 'remote-candidate', candidateType: 'host', address: '198.51.100.9', port: 4000 },
  { id: 'IA', type: 'inbound-rtp', kind: 'audio', codecId: 'CA', bytesReceived: o.inB ?? 0, packetsLost: o.lost ?? 0, packetsReceived: o.recv ?? 0, jitter: o.jitter ?? 0.005 },
  { id: 'OA', type: 'outbound-rtp', kind: 'audio', codecId: 'CA', bytesSent: o.outB ?? 0 },
  { id: 'CA', type: 'codec', mimeType: 'audio/opus' },
];
const meta = { now: 100_000, video: false, outgoing: true, startedAt: 70_000, end: 'hangup', pinned: true, restarts: 1, connMs: 800, rec: undefined };

describe('StatsAgg', () => {
  it('RTT min/avg/max/last over samples, ms rounded', () => {
    const a = new StatsAgg();
    [0.02, 0.06, 0.04].forEach((r, i) => a.add(rep(base({ rtt: r })), 1000 + i * 2000));
    expect(a.snapshot().rtt).toEqual({ min: 20, avg: 40, max: 60, last: 40 });
  });
  it('bitrate from byte deltas between the first and the last sample', () => {
    const a = new StatsAgg();
    a.add(rep(base({ inB: 1000, outB: 500 })), 0);
    a.add(rep(base({ inB: 1000 + 25_000, outB: 500 + 5000 })), 2000); // 100 kbit/s in, 20 out
    const s = a.snapshot();
    expect(s.inKbps).toBe(100);
    expect(s.outKbps).toBe(20);
  });
  it('a byte counter that drops is a new baseline, never a negative rate', () => {
    const a = new StatsAgg();
    a.add(rep(base({ inB: 50_000 })), 0);
    a.add(rep(base({ inB: 100 })), 1000);
    a.add(rep(base({ inB: 12_600 })), 2000);
    expect(a.snapshot().inKbps).toBe(50); // 12.5 kB over 2 s
  });
  it('no rate with a single sample or under a second', () => {
    const a = new StatsAgg();
    a.add(rep(base({ inB: 10 })), 0);
    expect(a.snapshot().inKbps).toBeNull();
    a.add(rep(base({ inB: 9000 })), 500);
    expect(a.snapshot().inKbps).toBeNull();
  });
  it('loss % overall, jitter max, codec names, selected pair, protocol and DTLS/SRTP info', () => {
    const a = new StatsAgg();
    a.add(rep(base({ lost: 1, recv: 99, jitter: 0.004 })), 0);
    a.add(rep(base({ lost: 5, recv: 195, jitter: 0.012 })), 2000);
    a.add(rep(base({ lost: 5, recv: 195, jitter: 0.002 })), 4000);
    const s = a.snapshot();
    expect(s.loss).toBe(2.5);
    expect(s.jit).toBe(12);
    expect(s.ca).toBe('opus');
    expect([s.local, s.remote, s.path, s.proto]).toEqual(['relay', 'host', 'relay', 'tls']);
    expect([s.dtls, s.cipher, s.srtp]).toEqual(['DTLS 1.2', 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', 'AES_CM_128_HMAC_SHA1_80']);
  });
  it('direct path uses the candidate protocol; video resolution and fps are read from inbound video', () => {
    const a = new StatsAgg();
    a.add(
      rep([
        { id: 'P', type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.01 },
        { id: 'L', type: 'local-candidate', candidateType: 'srflx', protocol: 'tcp' },
        { id: 'R', type: 'remote-candidate', candidateType: 'srflx' },
        { id: 'IV', type: 'inbound-rtp', mediaType: 'video', codecId: 'CV', frameWidth: 640, frameHeight: 480, framesPerSecond: 24.4, bytesReceived: 1 },
        { id: 'CV', type: 'codec', mimeType: 'video/VP8' },
      ]),
      0,
    );
    const s = a.snapshot();
    expect([s.path, s.proto, s.cv, s.res, s.fps]).toEqual(['direct', 'tcp', 'VP8', '640x480', 24]);
  });
  it('odd or missing stats (empty report, strings, NaN, negative) never throw and give nulls', () => {
    const a = new StatsAgg();
    a.add(rep([]), 0);
    a.add(rep([{ id: 'x', type: 'inbound-rtp', bytesReceived: 'lots', packetsLost: -3, jitter: NaN }, { type: 'candidate-pair', currentRoundTripTime: 'fast' }, { id: 'T', type: 'transport', dtlsCipher: '203.0.113.7:443', srtpCipher: 5 }]), 1000);
    const s = a.snapshot();
    expect(s.rtt).toBeNull();
    expect(s.loss).toBeNull();
    expect(s.inKbps).toBeNull();
    expect(s.cipher).toBeNull();
    expect(s.srtp).toBeNull();
    expect(a.samples).toBe(2);
  });
  it('a 0 round trip (no STUN response yet) is missing, not a measurement', () => {
    const a = new StatsAgg();
    a.add(rep(base({ rtt: 0 })), 0);
    expect(a.snapshot().rtt).toBeNull();
    a.add(rep(base({ rtt: 0.05 })), 2000);
    expect(a.snapshot().rtt).toEqual({ min: 50, avg: 50, max: 50, last: 50 });
  });
  it('RTT falls back to remote-inbound-rtp when the pair has none', () => {
    const a = new StatsAgg();
    a.add(rep([{ id: 'r', type: 'remote-inbound-rtp', roundTripTime: 0.123 }]), 0);
    expect(a.snapshot().rtt?.avg).toBe(123);
  });
});

describe('helpers', () => {
  it('codec and DTLS version words', () => {
    expect(codecName('audio/opus')).toBe('opus');
    expect(codecName('video/H264')).toBe('H264');
    expect(codecName('video/1.2.3.4')).toBeNull();
    expect(codecName(5)).toBeNull();
    expect(dtlsVersion('FEFD')).toBe('DTLS 1.2');
    expect(dtlsVersion('FEFC')).toBe('DTLS 1.3');
    expect(dtlsVersion('weird')).toBeNull();
  });
  it('quality word thresholds: the worse of RTT and loss', () => {
    expect(quality(40, 0)).toBe('excellent');
    expect(quality(80, 1)).toBe('excellent');
    expect(quality(81, 0)).toBe('good');
    expect(quality(100, 4)).toBe('fair');
    expect(quality(150, 3)).toBe('good');
    expect(quality(250, 0)).toBe('fair');
    expect(quality(400, 0)).toBe('poor');
    expect(quality(20, 9)).toBe('poor');
    expect(quality(60, null)).toBe('excellent');
    expect(quality(null, null)).toBeNull();
  });
});

describe('summary', () => {
  const agg = (): StatsAgg => {
    const a = new StatsAgg();
    a.add(rep(base({ inB: 0, outB: 0 })), 0);
    a.add(rep(base({ inB: 20_000, outB: 10_000, lost: 0, recv: 100 })), 2000);
    return a;
  };
  it('a connected call: encrypted, duration, restarts, timing', () => {
    const s = buildSummary(agg(), meta);
    expect(s).toMatchObject({ v: 1, connected: true, enc: 'yes', dur: 30, end: 'hangup', pinned: true, restarts: 1, connMs: 800, path: 'relay', proto: 'tls', inKbps: 80, outKbps: 40 });
  });
  it('never connected: no encryption claim, zero duration', () => {
    const s = buildSummary(new StatsAgg(), { ...meta, startedAt: null, connMs: null, end: 'ice-failed' });
    expect(s).toMatchObject({ connected: false, enc: 'none', dur: 0, rtt: null, path: null });
  });
  it('connected but the pin check never ran: honest warning variant', () => {
    expect(buildSummary(agg(), { ...meta, pinned: false }).enc).toBe('unconfirmed');
  });
  it('sanitize round-trips a summary and drops unknown keys, ids and address-like text', () => {
    const s = buildSummary(agg(), meta);
    expect(sanitizeSummary(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const dirty = { ...s, address: '203.0.113.7', callId: 'abc', cipher: '203.0.113.7', ca: 'a:b', local: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', res: '1.2.3.4', end: '1.2.3.4', fb: 'x' };
    const c = sanitizeSummary(dirty)!;
    expect(c).not.toHaveProperty('address');
    expect(c).not.toHaveProperty('callId');
    expect([c.cipher, c.ca, c.local, c.res, c.end, c.fb]).toEqual([null, null, null, null, null, null]);
    expect(sanitizeSummary(null)).toBeNull();
    expect(sanitizeSummary({ v: 2 })).toBeNull();
  });
  it('leak test: the summary of a call whose stats carried addresses has none', () => {
    const text = JSON.stringify(buildSummary(agg(), meta));
    for (const bad of ['203.0.113.7', '198.51.100.9', '54321', '4000', 'candidate', 'v=0', 'fingerprint']) expect(text).not.toContain(bad);
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(text).not.toMatch(/(?:[0-9a-f]{1,4}:){2,}/i);
  });
});
