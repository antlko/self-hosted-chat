import { describe, expect, it } from 'vitest';
import { TurnProvider } from './turn';
import { decodeSignal, encodeSignal, sdpFingerprints, sdpUfrag } from './signals';

const creds = (n: number) => ({ username: `${n}:x`, password: 'p', ttl: 3600, urls: ['turn:h:3478'] });

describe('TurnProvider', () => {
  it('caches credentials, refetches near expiry and on force, and dedupes concurrent fetches', async () => {
    let t = 0;
    let n = 0;
    const p = new TurnProvider(async () => creds(++n), () => t);
    const [a, b] = await Promise.all([p.get(), p.get()]);
    expect(a).toBe(b);
    expect(n).toBe(1);
    t = 2000 * 1000; // 55 % of the lifetime used: still cached
    await p.get();
    expect(n).toBe(1);
    t = 2800 * 1000; // < 25 % left
    await p.get();
    expect(n).toBe(2);
    await p.get(true);
    expect(n).toBe(3);
  });

  it('plans the next refresh at 50 % of the lifetime', async () => {
    const p = new TurnProvider(async () => creds(1), () => 0);
    expect(p.nextRefreshIn()).toBe(0);
    await p.get();
    expect(p.nextRefreshIn()).toBe(3600 * 500);
  });

  it('marks TURN unavailable only for a 404', async () => {
    const p = new TurnProvider(async () => Promise.reject(Object.assign(new Error('x'), { status: 404 })));
    await expect(p.get()).rejects.toBeTruthy();
    expect(p.unavailable).toBe(true);
    const q = new TurnProvider(async () => Promise.reject(new Error('offline')));
    await expect(q.get()).rejects.toBeTruthy();
    expect(q.unavailable).toBe(false);
  });
});

describe('signal payloads', () => {
  it('round-trips and validates', () => {
    expect(decodeSignal(encodeSignal({ t: 'offer', sdp: 'v=0' }))).toEqual({ t: 'offer', sdp: 'v=0' });
    expect(decodeSignal(encodeSignal({ t: 'hangup' }))).toEqual({ t: 'hangup' });
    const ice = { t: 'ice' as const, c: [{ candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 }] };
    expect(decodeSignal(encodeSignal(ice))).toEqual(ice);
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
    expect(decodeSignal(enc({ t: 'nope' }))).toBeNull();
    expect(decodeSignal(enc({ t: 'offer', sdp: 5 }))).toBeNull();
    expect(decodeSignal(enc({ t: 'offer', sdp: 'x'.repeat(30000) }))).toBeNull();
    expect(decodeSignal(enc({ t: 'ice', c: [{ candidate: 1 }] }))).toBeNull();
    expect(decodeSignal(new TextEncoder().encode('{bad'))).toBeNull();
  });

  it('ADR-006 additions: optional v:2, `ringing`, `ice` end flag; unknown types are dropped (what an old client does with `ringing`)', () => {
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
    expect(decodeSignal(enc({ t: 'accept', v: 2 }))).toEqual({ t: 'accept', v: 2 });
    expect(decodeSignal(enc({ t: 'accept' }))).toEqual({ t: 'accept' });
    expect(decodeSignal(enc({ t: 'offer', sdp: 'x', v: 2 }))).toEqual({ t: 'offer', sdp: 'x', v: 2 });
    expect(decodeSignal(enc({ t: 'answer', sdp: 'x', v: 3 }))).toEqual({ t: 'answer', sdp: 'x' });
    expect(decodeSignal(enc({ t: 'ringing' }))).toEqual({ t: 'ringing' });
    expect(decodeSignal(enc({ t: 'ice', c: [], end: true }))).toEqual({ t: 'ice', c: [], end: true });
    expect(decodeSignal(enc({ t: 'ice', c: [], end: 'yes' }))).toEqual({ t: 'ice', c: [] });
    expect(decodeSignal(enc({ t: 'ringing2' }))).toBeNull();
    expect(sdpUfrag('v=0\r\na=ice-ufrag:abcd\r\na=ice-pwd:x\r\n')).toBe('abcd');
    expect(sdpUfrag('v=0')).toBeNull();
  });

  it('extracts and normalises DTLS fingerprints', () => {
    const sdp = 'v=0\r\na=fingerprint:SHA-256 aa:bb\r\nm=audio\r\na=fingerprint:sha-256 AA:BB\r\n';
    expect(sdpFingerprints(sdp)).toEqual(['sha-256 AA:BB']);
    expect(sdpFingerprints('v=0')).toEqual([]);
  });
});

describe('TurnProvider with STUN-only (direct) credentials', () => {
  const direct = { username: '', password: '', ttl: 3600, urls: ['stun:s:3478'], direct: true };
  it('caches, refreshes on the same 50 % schedule and passes the direct flag through', async () => {
    let t = 0;
    let n = 0;
    const p = new TurnProvider(async () => (n++, direct), () => t);
    expect((await p.get()).direct).toBe(true);
    expect(p.nextRefreshIn()).toBe(3600 * 500);
    t = 2000 * 1000;
    await p.get();
    expect(n).toBe(1);
    t = 2800 * 1000;
    await p.get();
    expect(n).toBe(2);
    expect(p.unavailable).toBe(false);
  });
});
