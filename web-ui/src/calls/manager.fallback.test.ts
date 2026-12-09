/** ADR-008: direct-connection fallback (caller asks at 12 s, callee agrees, both widen the ICE configuration, caller restarts once). Fake timers via the harness clock. */
import { describe, expect, it, vi } from 'vitest';
import { CallChannel } from '../crypto/calls';
import { fromBase64Url } from '../crypto/bytes';
import { sign } from '../crypto/identity';
import { type Net, type Side, pairOfSides } from './harness.test-util';
import { fallbackEnabled, rtcFallbackConfig, setFallback } from './rtc';
import { type Signal, decodeSignal, encodeSignal } from './signals';
import { TurnProvider, cleanStun } from './turn';

const STUN = 'stun:stun.example.org:3478';
type Frame = { from: Side; to: Side; callId: string; blob: Uint8Array };
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
const rxTotal = (s: Side): number => Object.values(s.log.recent[0]?.rx ?? {}).reduce((a, b) => a + b, 0);
const restarts = (s: Side): number => s.peers[0]!.offers.filter((o) => o.iceRestart).length;
const policy = (c: RTCConfiguration | undefined): string | undefined => c?.iceTransportPolicy;
const stunUrls = (c: RTCConfiguration): string[] => (c.iceServers ?? []).flatMap((i) => (Array.isArray(i.urls) ? i.urls : [i.urls])).filter((u) => u.startsWith('stun'));
const tx = (s: Side, t: string): number => s.log.recent[0]?.tx[t] ?? 0;

/** Caller ringing -> callee accepted -> answer applied (the 12 s clock starts here). `stun` goes into both credentials. */
async function answered(o: { stun?: string[]; a?: boolean; b?: boolean } = {}): Promise<{ net: Net; A: Side; B: Side; step: (ms: number) => Promise<void> }> {
  const { net, A, B } = await pairOfSides();
  const stun = o.stun ?? [STUN];
  for (const s of [A, B]) s.creds = { ...s.creds, ...(stun.length ? { stun } : {}) };
  A.fallbackOn = o.a ?? true;
  B.fallbackOn = o.b ?? true;
  await A.mgr.startCall('chat', 'B', false);
  net.deliverCallMessage(A, B);
  await B.mgr.accept();
  await net.pump();
  expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
  const step = async (ms: number): Promise<void> => {
    A.clock.advance(ms);
    await net.pump();
  };
  return { net, A, B, step };
}

/** Candidates carrying addresses, to prove the recorder never keeps them. */
function gather(s: Side): void {
  s.peers[0]!.emitCandidate('candidate:1 1 udp 2122260223 203.0.113.7 54321 typ host');
  s.peers[0]!.emitCandidate('candidate:2 1 udp 1686052607 198.51.100.9 40000 typ srflx raddr 203.0.113.7 rport 54321');
}

describe('direct fallback: agreed path', () => {
  it('asks at exactly 12 s, both sides widen to policy all + STUN, the caller restarts ICE exactly once, then it connects', async () => {
    const { A, B, step } = await answered();
    gather(A);
    gather(B);
    expect(policy(A.peers[0]!.cfg)).toBe('relay');
    expect(stunUrls(A.peers[0]!.cfg)).toEqual([]); // the first configuration never carries STUN
    await step(11_999);
    expect(tx(A, 'direct')).toBe(0);
    expect(A.mgr.state.tryingDirect).toBe(false);
    const before = restarts(A); // the 6 s relay-only watchdog restart
    expect(before).toBe(1);
    await step(1);
    expect(tx(A, 'direct')).toBe(1);
    expect(tx(B, 'directok')).toBe(1);
    expect(A.peers[0]!.configs).toHaveLength(1);
    expect(B.peers[0]!.configs).toHaveLength(1);
    for (const s of [A, B]) {
      const c = s.peers[0]!.configs[0]!;
      expect(policy(c)).toBe('all');
      expect(stunUrls(c)).toEqual([STUN]);
      expect(c.iceServers![0]).toMatchObject({ username: '1:a', credential: 'p' }); // the relay server stays
      expect(c.iceCandidatePoolSize).toBe(1); // unchanged fields: a browser refuses to change them
    }
    expect(restarts(A)).toBe(before + 1);
    expect(A.mgr.state.tryingDirect).toBe(true);
    expect(B.mgr.state.tryingDirect).toBe(true);
    // the 14 s watchdog restart is cancelled: the direct restart is the last one
    await step(8000);
    expect(restarts(A)).toBe(before + 1);
    expect(B.peers[0]!.srd.filter((x) => x.type === 'offer')).toHaveLength(3); // first, 6 s restart, direct restart
    // success
    A.peers[0]!.stats = [
      { id: 't', type: 'transport', selectedCandidatePairId: 'p' },
      { id: 'p', type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' },
      { id: 'l', type: 'local-candidate', candidateType: 'host', address: '203.0.113.7', port: 54321 },
      { id: 'r', type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.9', port: 40000 },
    ];
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(A.mgr.state.tryingDirect).toBe(false);
    expect(B.mgr.state.tryingDirect).toBe(false);
    A.clock.advance(500);
    await vi.waitFor(() => expect(A.log.recent[0]!.pair?.local).toBe('host'));
    expect(A.log.recent[0]!.pair?.remote).toBe('srflx');
    for (const s of [A, B]) {
      const r = s.log.recent[0]!;
      expect(r.fallback).toBe('connected');
      expect(r.events.some((e) => e.k === 'fallback' && e.v === 'agreed')).toBe(true);
      // diagnostics: outcome and candidate TYPES only, never addresses, ports, candidate text or the STUN host
      const dump = JSON.stringify(r) + s.log.formatDiagnostics();
      expect(dump).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b|54321|40000|candidate:|stun\.example|stun:/);
    }
  });

  it('a watchdog restart still running when the directok arrives is followed by the direct restart (new configuration), exactly once', async () => {
    const { net, A, step } = await answered();
    const pc = A.peers[0]!;
    const real = pc.createOffer.bind(pc);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    pc.createOffer = async (o) => {
      await gate;
      return real(o);
    };
    await step(12_000); // the 6 s restart is blocked inside createOffer; the request, the reply and the agreement all happen meanwhile
    expect(policy(pc.configs[0])).toBe('all'); // widened at once; the direct restart waits for the running negotiation
    expect(restarts(A)).toBe(0);
    release();
    await net.pump();
    expect(restarts(A)).toBe(2); // the 6 s one, then the direct one (with the new configuration)
    await step(20_000);
    expect(restarts(A)).toBe(2); // and the 14 s one is cancelled
  });
});

describe('direct fallback: no agreement, no exposure', () => {
  it('callee setting OFF: directno, nobody widens, never asked again, the call goes on relay-only (14 s restart still runs)', async () => {
    const { A, B, step } = await answered({ b: false });
    gather(B);
    await step(12_000);
    expect(tx(A, 'direct')).toBe(1);
    expect(tx(B, 'directno')).toBe(1);
    expect(tx(B, 'directok')).toBe(0);
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(B.peers[0]!.configs).toHaveLength(0);
    expect(policy(B.peers[0]!.cfg)).toBe('relay');
    expect(A.log.recent[0]!.fallback).toBe('refused');
    expect(B.log.recent[0]!.fallback).toBe('refused');
    expect(A.mgr.state.tryingDirect).toBe(false);
    expect(B.mgr.state.tryingDirect).toBe(false);
    await step(2000);
    expect(restarts(A)).toBe(2); // 6 s and 14 s, both relay-only
    await step(10_000);
    expect(tx(A, 'direct')).toBe(1);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(B.log.recent[0]!.cands.host).toBe(1); // only what the test emitted; the manager changed nothing
  });

  it('old callee that drops the unknown frame: resend at +2 s, hint until +3 s, then relay-only for good', async () => {
    const { net, A, B, step } = await answered();
    net.tap = async (f: Frame) => ((f.from === A && (await net.signalOf(f))?.t === 'direct') ? null : f.blob);
    await step(12_000);
    expect(tx(A, 'direct')).toBe(1);
    expect(A.mgr.state.tryingDirect).toBe(false); // the hint is for an agreed attempt only
    await step(1999);
    expect(tx(A, 'direct')).toBe(1);
    await step(1);
    expect(tx(A, 'direct')).toBe(2); // the one resend, 2 s after the request
    await step(999);
    expect(A.log.recent[0]!.fallback).toBeNull(); // 2.999 s: still waiting
    await step(1);
    expect(A.log.recent[0]!.fallback).toBe('noreply'); // 3 s
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(B.log.recent[0]!.rx.direct).toBeUndefined();
    await step(5000);
    expect(tx(A, 'direct')).toBe(2); // never retried
    expect(A.peers[0]!.configs).toHaveLength(0);
    await step(20_000);
    expect(A.mgr.state.phase).toBe('ended');
    expect(A.mgr.state.endReason).toBe('failed'); // the normal 30 s first-connect timeout
  });

  it('caller setting OFF (also when switched off during the call): nothing about direct is sent', async () => {
    const { A, B, step } = await answered();
    A.fallbackOn = false;
    await step(20_000);
    expect(tx(A, 'direct')).toBe(0);
    expect(B.log.recent[0]!.rx.direct).toBeUndefined();
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(B.peers[0]!.configs).toHaveLength(0);
    expect(A.log.recent[0]!.fallback).toBeNull();
  });

  it('no `stun` from the server (old server) or an invalid one: nothing is sent', async () => {
    for (const stun of [[], ['stun:a:1', 'stun:b:2', 'stun:c:3'], ['http://x/y', 'stun:host']]) {
      const { A, step } = await answered({ stun });
      await step(20_000);
      expect(tx(A, 'direct')).toBe(0);
      expect(A.peers[0]!.configs).toHaveLength(0);
    }
  });

  it('already connected at 12 s: no fallback (also with DTLS done at 11.999 s)', async () => {
    const { A, B, step } = await answered();
    await step(11_999);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    await step(30_000);
    expect(A.mgr.state.phase).toBe('active');
    expect(tx(A, 'direct')).toBe(0);
    expect(A.peers[0]!.configs).toHaveLength(0);
  });

  it('a reconnect never starts a fallback (first connect only)', async () => {
    const { A, B, step } = await answered();
    await step(1000);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    await step(500);
    A.peers[0]!.setIce('failed');
    B.peers[0]!.setIce('failed');
    await step(25_000);
    expect(A.mgr.state.phase).toBe('reconnecting');
    expect(tx(A, 'direct')).toBe(0);
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(B.peers[0]!.configs).toHaveLength(0);
  });
});

describe('direct fallback: ICE connected but DTLS stuck', () => {
  it('still counts as not connected: the request goes out at 12 s and the direct restart follows', async () => {
    const { A, B, step } = await answered();
    A.peers[0]!.setIce('connected', false);
    B.peers[0]!.setIce('connected', false);
    await step(11_999);
    const before = restarts(A); // the DTLS-stall restart at 8 s
    expect(before).toBe(1);
    expect(tx(A, 'direct')).toBe(0);
    await step(1);
    expect(tx(A, 'direct')).toBe(1);
    expect(policy(A.peers[0]!.configs[0])).toBe('all');
    expect(policy(B.peers[0]!.configs[0])).toBe('all');
    expect(restarts(A)).toBe(before + 1);
    expect(A.mgr.state.phase).toBe('connecting');
  });
});

describe('direct fallback: replay, duplicates and hostile frames', () => {
  it('a lost directok is repaired by the resend (the callee answers again, applies once); a replayed directok is dropped', async () => {
    const { net, A, B, step } = await answered();
    const ok: Uint8Array[] = [];
    let drop = 1;
    net.tap = async (f: Frame) => {
      if (f.from === B && (await net.signalOf(f))?.t === 'directok') {
        ok.push(f.blob);
        if (drop-- > 0) return null;
      }
      return f.blob;
    };
    await step(12_000);
    expect(A.peers[0]!.configs).toHaveLength(0); // the first reply was lost
    const before = restarts(A);
    await step(2000); // 14 s: the watchdog restart (relay-only) and the resend fire together
    expect(tx(A, 'direct')).toBe(2);
    expect(tx(B, 'directok')).toBe(2);
    expect(B.peers[0]!.configs).toHaveLength(1); // idempotent on the callee
    expect(A.peers[0]!.configs).toHaveLength(1);
    expect(restarts(A)).toBe(before + 2); // the 14 s watchdog restart and the one direct restart
    // the lost frame arrives late and the delivered one is replayed: both are dropped
    for (const b of ok) A.mgr.onRelay({ fromUser: 'B', callId: A.sentMessages[0]!.body.callId, blob: b });
    await tick(60);
    await step(20_000);
    expect(A.peers[0]!.configs).toHaveLength(1);
    expect(restarts(A)).toBe(before + 2);
  });

  it('callee: duplicates of `direct` are answered at most 3 times and widen the configuration once', async () => {
    const { net, A, B } = await pairOfSides();
    B.creds = { ...B.creds, stun: [STUN] };
    const h = await handCaller(net, A, B);
    await h.send({ t: 'offer', sdp: 'v=0\r\na=ice-ufrag:o1\r\na=fingerprint:sha-256 AA:11\r\n' });
    B.clock.advance(10_000);
    for (let i = 0; i < 6; i++) await h.send({ t: 'direct' });
    expect(h.got.filter((g) => g.t === 'directok')).toHaveLength(3);
    expect(B.peers[0]!.configs).toHaveLength(1);
    expect(policy(B.peers[0]!.configs[0])).toBe('all');
    expect(stunUrls(B.peers[0]!.configs[0]!)).toEqual([STUN]);
  });

  it('callee: `direct` after the call is connected is refused and changes nothing; after it ended it is ignored', async () => {
    const { net, A, B } = await pairOfSides();
    B.creds = { ...B.creds, stun: [STUN] };
    const h = await handCaller(net, A, B);
    await h.send({ t: 'offer', sdp: 'v=0\r\na=ice-ufrag:o1\r\na=fingerprint:sha-256 AA:11\r\n' });
    B.clock.advance(10_000);
    B.peers[0]!.setIce('connected');
    expect(B.mgr.state.phase).toBe('active');
    await h.send({ t: 'direct' });
    expect(h.got.filter((g) => g.t === 'directno')).toHaveLength(1);
    expect(h.got.some((g) => g.t === 'directok')).toBe(false);
    expect(B.peers[0]!.configs).toHaveLength(0);
    B.mgr.hangup();
    await tick(40);
    const seen = h.got.length;
    h.b.mgr.onRelay({ fromUser: 'A', callId: h.callId, blob: await h.ch.seal(encodeSignal({ t: 'direct' })) });
    await tick(60);
    expect(h.got.length).toBe(seen);
  });

  it('callee: `direct` before it has accepted or has an offer applied is ignored', async () => {
    const { net, A, B } = await pairOfSides();
    const key = new Uint8Array(32).fill(5);
    const callId = 'early-direct';
    const ch = new CallChannel({ callId, callKey: key, role: 'caller', sign: (d) => sign(A.ident.privateKey, d), peerIdentityPub: B.ident.publicRaw, selfDeviceId: 'dev-A', peerDeviceId: 'dev-B' });
    B.mgr.onCallMessage({ chatId: 'chat', fromUserId: 'A', callId, callKey: btoa(String.fromCharCode(...key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), video: false, ts: B.clock.now(), outgoing: false, direct: true });
    net.tap = async () => null;
    B.mgr.onRelay({ fromUser: 'A', callId, blob: await ch.seal(encodeSignal({ t: 'direct' })) });
    await tick(60);
    expect(tx(B, 'directok') + tx(B, 'directno')).toBe(0);
  });

  it('caller: an unsolicited directok / directno / direct (no request of ours, or after a timeout) changes nothing', async () => {
    const { net, A, B, step } = await answeredByOld();
    const old = oldCallee(net, A, B);
    await old.accept();
    await net.pump();
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    await old.send({ t: 'directok' });
    await old.send({ t: 'directno' });
    await old.send({ t: 'direct' });
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(tx(A, 'directok') + tx(A, 'directno')).toBe(0);
    // after our own request timed out (the old callee never answers) a late directok is ignored too
    await step(12_000);
    await step(3000);
    expect(A.log.recent[0]!.fallback).toBe('noreply');
    const r = restarts(A);
    await old.send({ t: 'directok' });
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(restarts(A)).toBe(r);
  });

  it('a directok that arrives after the call ended is dropped', async () => {
    const { net, A, B, step } = await answeredByOld();
    const old = oldCallee(net, A, B);
    await old.accept();
    await net.pump();
    await step(12_000);
    A.mgr.hangup();
    await tick(20);
    const n = A.peers[0]!.configs.length;
    A.mgr.onRelay({ fromUser: 'B', callId: A.sentMessages[0]!.body.callId, blob: await old.ch.seal(encodeSignal({ t: 'directok' })) });
    await tick(40);
    expect(A.peers[0]!.configs).toHaveLength(n);
  });
});

/** The caller rings; nobody accepts yet (an `oldCallee` takes the other end by hand). */
async function answeredByOld(): Promise<{ net: Net; A: Side; B: Side; step: (ms: number) => Promise<void> }> {
  const { net, A, B } = await pairOfSides();
  A.creds = { ...A.creds, stun: [STUN] };
  await A.mgr.startCall('chat', 'B', false);
  net.deliverCallMessage(A, B);
  return {
    net,
    A,
    B,
    step: async (ms) => {
      A.clock.advance(ms);
      await net.pump();
    },
  };
}

/** A previous-version callee driven by hand: answers every new offer, ignores every unknown frame (so it never replies to `direct`). */
function oldCallee(net: Net, A: Side, B: Side) {
  const callId = A.sentMessages.at(-1)!.body.callId;
  const ch = new CallChannel({ callId, callKey: fromBase64Url(A.sentMessages.at(-1)!.body.callKey), role: 'callee', sign: (d) => sign(B.ident.privateKey, d), peerIdentityPub: A.ident.publicRaw, selfDeviceId: 'dev-B', peerDeviceId: 'dev-A' });
  const send = async (sig: Signal): Promise<void> => {
    const seen = rxTotal(A);
    A.mgr.onRelay({ fromUser: 'B', callId, blob: await ch.seal(encodeSignal(sig)) });
    await vi.waitFor(() => expect(rxTotal(A)).toBeGreaterThan(seen));
    await tick(2);
  };
  const answered = new Set<string>();
  net.tap = async (f: Frame) => {
    if (f.from !== A) return null;
    const sig = decodeSignal(await ch.open(f.blob));
    const u = sig?.t === 'offer' ? /a=ice-ufrag:(\S+)/.exec(sig.sdp)?.[1] : undefined;
    if (u && !answered.has(u)) {
      answered.add(u);
      await send({ t: 'answer', sdp: `v=0\r\na=ice-ufrag:old${answered.size}\r\na=fingerprint:sha-256 BB:22\r\n` });
    }
    return null;
  };
  return { ch, send, accept: () => send({ t: 'accept' }) };
}

/** A caller driven by hand against the real new callee B (to send frames a real caller never would). */
async function handCaller(net: Net, A: Side, B: Side) {
  const key = new Uint8Array(32).fill(9);
  const callId = 'hand-call';
  const ch = new CallChannel({ callId, callKey: key, role: 'caller', sign: (d) => sign(A.ident.privateKey, d), peerIdentityPub: B.ident.publicRaw, selfDeviceId: 'dev-A', peerDeviceId: 'dev-B' });
  B.mgr.onCallMessage({ chatId: 'chat', fromUserId: 'A', callId, callKey: btoa(String.fromCharCode(...key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), video: false, ts: B.clock.now(), outgoing: false, direct: true });
  const got: Signal[] = [];
  net.tap = async (f: Frame) => {
    const sig = decodeSignal(await ch.open(f.blob));
    if (sig) got.push(sig);
    return null;
  };
  B.fallbackOn = true;
  await B.mgr.accept();
  await net.pump();
  return {
    b: B,
    ch,
    callId,
    got,
    send: async (sig: Signal): Promise<void> => {
      const seen = rxTotal(B);
      B.mgr.onRelay({ fromUser: 'A', callId, blob: await ch.seal(encodeSignal(sig)) });
      await vi.waitFor(() => expect(rxTotal(B)).toBeGreaterThan(seen));
      await tick(10);
      await net.pump();
    },
  };
}

describe('direct fallback: consent gates', () => {
  it('callee: a `direct` 9.999 s after its offer is refused, at 10.000 s agreed (an honest caller asks at 12 s and is agreed)', async () => {
    for (const [ms, want] of [[9999, 'directno'], [10_000, 'directok']] as const) {
      const { net, A, B } = await pairOfSides();
      B.creds = { ...B.creds, stun: [STUN] };
      const h = await handCaller(net, A, B);
      await h.send({ t: 'offer', sdp: 'v=0\r\na=ice-ufrag:o1\r\na=fingerprint:sha-256 AA:11\r\n' });
      B.clock.advance(ms);
      await h.send({ t: 'direct' });
      expect(h.got.filter((g) => g.t === want)).toHaveLength(1);
      expect(B.peers[0]!.configs).toHaveLength(want === 'directok' ? 1 : 0);
    }
  });

  it('callee: media already up (connectionState connected) refuses even after 10 s', async () => {
    const { net, A, B } = await pairOfSides();
    B.creds = { ...B.creds, stun: [STUN] };
    const h = await handCaller(net, A, B);
    await h.send({ t: 'offer', sdp: 'v=0\r\na=ice-ufrag:o1\r\na=fingerprint:sha-256 AA:11\r\n' });
    B.clock.advance(11_000);
    B.peers[0]!.setConn('connected');
    await h.send({ t: 'direct' });
    expect(h.got.some((g) => g.t === 'directno')).toBe(true);
    expect(B.peers[0]!.configs).toHaveLength(0);
  });

  it('caller: asks at 12 s, relay connects, the callee\'s directok arrives late => no widening, no restart', async () => {
    const { net, A, B, step } = await answered();
    const held: Frame[] = [];
    net.tap = async (f: Frame) => (f.from === B && (await net.signalOf(f))?.t === 'directok' ? (held.push(f), null) : f.blob);
    await step(12_000);
    expect(tx(A, 'direct')).toBe(1);
    expect(held).toHaveLength(1);
    const before = restarts(A);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    A.mgr.onRelay({ fromUser: 'B', callId: A.sentMessages[0]!.body.callId, blob: held[0]!.blob });
    await tick(60);
    await step(20_000);
    expect(A.peers[0]!.configs).toHaveLength(0);
    expect(restarts(A)).toBe(before);
    expect(A.mgr.state.tryingDirect).toBe(false);
  });
});

describe('signals, setting and credentials', () => {
  it('decode: the three new types carry no fields; unknown extras are dropped', () => {
    const d = (o: unknown): Signal | null => decodeSignal(new TextEncoder().encode(JSON.stringify(o)));
    for (const t of ['direct', 'directok', 'directno']) expect(d({ t, x: 1 })).toEqual({ t });
    expect(d({ t: 'directmaybe' })).toBeNull();
  });

  it('cleanStun: at most 2 entries, stun:/stuns: + host:port, no query, no junk', () => {
    expect(cleanStun(['stun:a.example:3478', 'stuns:b.example:5349'])).toEqual(['stun:a.example:3478', 'stuns:b.example:5349']);
    expect(cleanStun(['stun:[2001:db8::1]:3478', 'stun:1.2.3.4:19302'])).toHaveLength(2);
    expect(cleanStun(['stun:a:1', 'stun:b:2', 'stun:c:3'])).toEqual([]);
    expect(cleanStun(['stun:a.example:3478?transport=udp', 'turn:a.example:3478', 'stun:a.example', 'stun:a.example:0', 'stun:a.example:70000', 'stun:u@a.example:3478', 5, null])).toEqual([]);
    expect(cleanStun(undefined)).toEqual([]);
    expect(cleanStun('stun:a:1')).toEqual([]);
  });

  it('TurnProvider keeps a valid `stun`, drops an invalid one and tolerates its absence', async () => {
    const base = { username: 'u', password: 'p', ttl: 3600, urls: ['turn:h:3478'] };
    expect((await new TurnProvider(async () => ({ ...base, stun: ['stun:h:3478'] })).get()).stun).toEqual(['stun:h:3478']);
    expect((await new TurnProvider(async () => ({ ...base, stun: ['x'] })).get()).stun).toBeUndefined();
    expect((await new TurnProvider(async () => base).get()).stun).toBeUndefined();
  });

  it('rtcFallbackConfig: relay server kept, STUN added as its own server, policy all; STUN-only credentials are left alone', () => {
    const c = rtcFallbackConfig({ username: 'u', password: 'p', ttl: 1, urls: ['turn:h:3478'] }, [STUN]);
    expect(c.iceTransportPolicy).toBe('all');
    expect(c.iceServers).toEqual([{ urls: ['turn:h:3478'], username: 'u', credential: 'p' }, { urls: [STUN] }]);
    expect(rtcFallbackConfig({ username: '', password: '', ttl: 1, urls: ['stun:h:1'], direct: true }, [STUN]).iceServers).toEqual([{ urls: ['stun:h:1'] }]);
  });

  it('the setting is ON by default; only the stored "0" turns it off; blocked storage keeps the default', () => {
    localStorage.clear();
    expect(fallbackEnabled()).toBe(true);
    setFallback(false);
    expect(localStorage.getItem('calls.fallback')).toBe('0');
    expect(fallbackEnabled()).toBe(false);
    setFallback(true);
    expect(fallbackEnabled()).toBe(true);
    localStorage.setItem('calls.fallback', 'whatever');
    expect(fallbackEnabled()).toBe(true);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(fallbackEnabled()).toBe(true);
    get.mockRestore();
    localStorage.clear();
  });
});
