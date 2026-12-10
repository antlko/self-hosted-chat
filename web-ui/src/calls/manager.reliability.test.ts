/** ADR-006: reliable signalling, watchdogs, DTLS gating, pre-warm, `ringing`, mixed versions and the diagnostics recorder (fake timers via the harness clock). */
import { describe, expect, it, vi } from 'vitest';
import { CallChannel } from '../crypto/calls';
import { fromBase64Url, toBase64Url } from '../crypto/bytes';
import { sign } from '../crypto/identity';
import { CallLog } from './calllog';
import { type Side, type Net, type FakeTrack, connect, pairOfSides } from './harness.test-util';
import { type Signal, decodeSignal, encodeSignal } from './signals';

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
type Frame = { from: Side; to: Side; callId: string; blob: Uint8Array };

/** Drops the first `n` frames of `type` sent by `from` (the type is read with a spy channel). */
function dropFirst(net: Net, from: Side, type: string, n = 1, only?: (s: Signal) => boolean): { dropped: number } {
  const st = { dropped: 0 };
  net.tap = async (f: Frame) => {
    const sig = f.from === from ? await net.signalOf(f) : null;
    if (sig?.t === type && (!only || only(sig)) && st.dropped < n) {
      st.dropped++;
      return null;
    }
    return f.blob;
  };
  return st;
}

async function ring(net: Net, A: Side, B: Side): Promise<string> {
  await A.mgr.startCall('chat', 'B', false);
  net.deliverCallMessage(A, B);
  return A.sentMessages[0]!.body.callId;
}
/** Frames this side has opened and counted (a condition to wait on after handing it a frame). */
const rxTotal = (s: Side): number => Object.values(s.log.recent[0]?.rx ?? {}).reduce((a, b) => a + b, 0);
const ufragOf = (sdp: string | undefined): string | null => /a=ice-ufrag:(\S+)/.exec(sdp ?? '')?.[1] ?? null;

describe('one lost frame no longer stalls a call (no 30 s timeout)', () => {
  it('lost offer: the caller watchdog resends the same offer at 3 s (no new createOffer)', async () => {
    const { net, A, B } = await pairOfSides();
    const lost = dropFirst(net, A, 'offer');
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    expect(lost.dropped).toBe(1);
    expect(B.peers[0]!.srd).toHaveLength(0);
    A.clock.advance(2999);
    await net.pump();
    expect(B.peers[0]!.srd).toHaveLength(0);
    A.clock.advance(1);
    await net.pump();
    expect(B.peers[0]!.srd).toEqual([{ type: 'offer', ufrag: ufragOf(A.peers[0]!.localDescription!.sdp) }]);
    expect(A.peers[0]!.offers).toHaveLength(1);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(B.mgr.state.phase).toBe('active');
  });

  it('lost answer: the offer resend makes the callee answer again from localDescription, without a second setRemoteDescription', async () => {
    const { net, A, B } = await pairOfSides();
    const lost = dropFirst(net, B, 'answer');
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    expect(lost.dropped).toBe(1);
    expect(A.peers[0]!.remoteDescription).toBeNull();
    A.clock.advance(3000);
    await net.pump();
    expect(B.peers[0]!.srd).toHaveLength(1);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    expect(B.log.recent[0]!.tx.answer).toBe(2);
    expect(B.log.recent[0]!.dups.offer).toBe(1);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
  });

  it('lost accept: the callee repeats it at 4 s and the call proceeds', async () => {
    const { net, A, B } = await pairOfSides();
    const lost = dropFirst(net, B, 'accept');
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    expect(A.mgr.state.phase).toBe('outgoing');
    B.clock.advance(4000);
    await net.pump();
    expect(lost.dropped).toBe(1);
    expect(A.mgr.state.phase).toBe('connecting');
    expect(B.peers[0]!.srd).toHaveLength(1);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
  });

  it('lost ICE candidates (every incremental frame of one side): the end-of-gathering resend repairs them', async () => {
    for (const lossy of ['A', 'B'] as const) {
      const { net, A, B } = await pairOfSides();
      const from = lossy === 'A' ? A : B;
      const to = lossy === 'A' ? B : A;
      const lost = dropFirst(net, from, 'ice', 99, (s) => s.t === 'ice' && !s.end);
      await ring(net, A, B);
      await B.mgr.accept();
      await net.pump();
      for (const c of ['candidate:1 1 udp 1 10.0.0.1 1 typ relay', 'candidate:2 1 tcp 1 10.0.0.2 2 typ relay', 'candidate:3 1 udp 1 10.0.0.3 3 typ relay']) from.peers[0]!.emitCandidate(c);
      A.clock.advance(100);
      await net.pump();
      expect(lost.dropped).toBeGreaterThan(0);
      expect(to.peers[0]!.added).toHaveLength(0);
      from.peers[0]!.endGathering();
      await net.pump();
      expect(to.peers[0]!.added).toHaveLength(3);
      A.peers[0]!.setIce('connected');
      B.peers[0]!.setIce('connected');
      expect(A.mgr.state.phase).toBe('active');
      expect(B.mgr.state.phase).toBe('active');
    }
  });

  it('end of gathering resends ALL candidates in chunks of at most 32, the last one marked end; every frame is a new seal', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    net.queue.length = 0;
    const before = A.relayCalls;
    for (let i = 0; i < 60; i++) A.peers[0]!.emitCandidate(`candidate:${i} 1 udp 1 10.0.0.${i % 250} ${i + 1} typ relay`);
    A.peers[0]!.endGathering();
    await vi.waitFor(() => expect(A.relayCalls - before).toBe(10)); // 7 batches of 8, the rest of 4, then the chunks 32 + 28
    const sigs: Signal[] = [];
    for (const f of net.queue) if (f.from === A) sigs.push((await net.signalOf(f))!);
    const ice = sigs.filter((s): s is Extract<Signal, { t: 'ice' }> => s.t === 'ice');
    const tail = ice.slice(-2);
    expect(tail.map((x) => x.c.length)).toEqual([32, 28]);
    expect(tail[1]!.end).toBe(true);
    expect(tail[0]!.end).toBeUndefined();
    expect(ice.every((x) => x.c.length <= 32)).toBe(true);
    const blobs = new Set(net.queue.filter((f) => f.from === A).map((f) => toBase64Url(f.blob)));
    expect(blobs.size).toBe(net.queue.filter((f) => f.from === A).length);
  });

  it('ice frames that could not be sent are kept (cap 24) and resent when the connection is back', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await net.pump();
    net.offline = true;
    const before = A.relayCalls;
    for (let b = 0; b < 30; b++) for (let i = 0; i < 8; i++) A.peers[0]!.emitCandidate(`candidate:${b}-${i} 1 udp 1 10.0.0.1 1 typ relay`);
    await vi.waitFor(() => expect(A.relayCalls - before).toBe(30)); // all 30 batches were sealed and refused while offline
    net.offline = false;
    net.queue.length = 0;
    A.mgr.flushPending();
    await tick(40);
    const ice: Signal[] = [];
    for (const f of net.queue) {
      const s = await net.signalOf(f);
      if (s?.t === 'ice') ice.push(s);
    }
    expect(ice).toHaveLength(24);
  });
});

describe('duplicates are no-ops; a changed fingerprint on a resend still fails the call', () => {
  /** B's answers are held back so A's watchdog resends the offer (B answers again); returns them in order. */
  async function heldAnswers(net: Net, A: Side, B: Side): Promise<{ callId: string; held: Uint8Array[] }> {
    const held: Uint8Array[] = [];
    net.tap = async (f: Frame) => {
      if (f.from === B && (await net.signalOf(f))?.t === 'answer') {
        held.push(f.blob);
        return null;
      }
      return f.blob;
    };
    const callId = await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    return { callId, held };
  }

  it('duplicate offer and duplicate answer change nothing', async () => {
    const { net, A, B } = await pairOfSides();
    const { callId, held } = await heldAnswers(net, A, B);
    A.clock.advance(3000);
    await net.pump();
    expect(held).toHaveLength(2); // the answer and its resend
    expect(B.peers[0]!.srd).toHaveLength(1);
    expect(B.log.recent[0]!.dups.offer).toBe(1);
    net.tap = null;
    for (const blob of held) A.mgr.onRelay({ fromUser: 'B', callId, blob });
    await vi.waitFor(() => expect(A.log.recent[0]!.dups.answer).toBe(1));
    expect(A.peers[0]!.srd.filter((x) => x.type === 'answer')).toHaveLength(1);
    expect(A.mgr.state.phase).toBe('connecting');
    A.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
  });

  it('a resent OFFER with a different DTLS fingerprint fails the call at the callee', async () => {
    const { net, A, B } = await pairOfSides();
    await heldAnswers(net, A, B);
    const ld = A.peers[0]!.localDescription!;
    A.peers[0]!.localDescription = { type: ld.type, sdp: ld.sdp.replace('AA:11', 'EE:99') };
    A.clock.advance(3000);
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' });
    expect(B.peers[0]!.srd).toHaveLength(1);
  });

  it('a resent ANSWER with a different DTLS fingerprint fails the call at the caller (the pin check runs before the duplicate check)', async () => {
    const { net, A, B } = await pairOfSides();
    const { callId, held } = await heldAnswers(net, A, B);
    const ld = B.peers[0]!.localDescription!;
    B.peers[0]!.localDescription = { type: ld.type, sdp: ld.sdp.replace('BB:22', 'EE:99') };
    A.clock.advance(3000);
    await net.pump();
    expect(held).toHaveLength(2);
    net.tap = null;
    for (const blob of held) A.mgr.onRelay({ fromUser: 'B', callId, blob });
    await vi.waitFor(() => expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' }));
  });

  it('a duplicate accept after the answer was applied sends nothing', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    const before = A.log.recent[0]!.tx.offer;
    B.clock.advance(4000); // the repeat timer is already stopped (offer arrived); a late duplicate is also harmless
    await net.pump();
    expect(A.log.recent[0]!.tx.offer).toBe(before);
  });
});

describe('early offer, microphone failure, pre-warm', () => {
  it('an offer that arrives while getUserMedia is pending is stashed and applied afterwards (with the early ICE)', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    let open!: () => void;
    B.mediaGate = new Promise<void>((r) => (open = r));
    const acc = B.mgr.accept();
    await net.pump();
    expect(A.mgr.state.phase).toBe('connecting'); // the accept left BEFORE the microphone was granted
    expect(A.peers[0]!.offers).toHaveLength(1);
    expect(B.media).toHaveLength(0);
    expect(B.peers[0]!.srd).toHaveLength(0);
    A.peers[0]!.emitCandidate();
    A.clock.advance(100);
    await net.pump();
    open();
    await acc;
    await net.pump();
    expect(B.peers[0]!.srd.map((x) => x.type)).toEqual(['offer']);
    expect(B.peers[0]!.senders).toHaveLength(1);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    expect(B.peers[0]!.added).toHaveLength(1);
  });

  it('getUserMedia denied after accept: the callee sends hangup (not decline), the caller saw accept first', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    let open!: () => void;
    B.mediaGate = new Promise<void>((r) => (open = r));
    B.mediaError = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    const acc = B.mgr.accept();
    await net.pump();
    open();
    await acc;
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'denied' });
    const rx = A.log.recent[0]!.rx;
    expect(rx.accept).toBe(1);
    expect(rx.hangup).toBe(1);
    expect(rx.decline).toBeUndefined();
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'hangup' });
  });

  it('pre-warm: both connections exist before the accept with pool size 1; the callee sends only `ringing` and opens no microphone', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await net.pump();
    expect(A.peers).toHaveLength(1);
    expect(B.peers).toHaveLength(1);
    expect(A.peers[0]!.cfg.iceCandidatePoolSize).toBe(1);
    expect(B.peers[0]!.cfg.iceCandidatePoolSize).toBe(1);
    expect(B.media).toHaveLength(0);
    expect(B.peers[0]!.senders).toHaveLength(0);
    expect(Object.keys(B.log.recent[0]!.tx)).toEqual(['ringing']);
    expect(A.peers[0]!.offers).toHaveLength(0);
    B.mgr.decline();
    await net.pump();
    expect(B.peers[0]!.closed).toBe(true);
    expect(A.peers[0]!.closed).toBe(true);
  });

  it('TURN credentials: a refresh that fell due while the page was hidden runs when it becomes visible', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    const before = A.turnFetches;
    A.clock.t += 3600 * 500 + 10; // timers were throttled: the 50 % refresh is overdue but did not fire
    A.mgr.onVisible();
    await tick();
    expect(A.turnFetches).toBe(before + 1);
    expect(A.peers[0]!.configs).toHaveLength(1);
  });
});

describe('ringing', () => {
  it('the callee sends `ringing` once when the incoming screen shows; the caller shows Ringing (not before)', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    expect(A.mgr.state.ringing).toBe(false);
    net.deliverCallMessage(A, B);
    await net.pump();
    expect(A.mgr.state).toMatchObject({ phase: 'outgoing', ringing: true });
    expect(B.log.recent[0]!.tx.ringing).toBe(1);
    await B.mgr.accept();
    await net.pump();
    expect(B.log.recent[0]!.tx.ringing).toBe(1);
  });
});

describe('connection watchdogs', () => {
  it('active only when connectionState is connected (ICE connected alone keeps "connecting")', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('connected', false);
    expect(A.mgr.state.phase).toBe('connecting');
    expect(A.mgr.state.startedAt).toBeNull();
    A.peers[0]!.setConn('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(A.mgr.state.startedAt).not.toBeNull();
  });

  it('caller restarts ICE at exactly 6 s and 14 s after both descriptions are set; the slow-network hint appears at 5 s', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump(); // answer applied: the timers start here
    const a = A.peers[0]!;
    a.setIce('checking');
    A.clock.advance(4999);
    expect(A.mgr.state.slow).toBe(false);
    A.clock.advance(1);
    expect(A.mgr.state.slow).toBe(true);
    expect(B.mgr.state.slow).toBe(true);
    A.clock.advance(999);
    expect(a.offers).toHaveLength(1);
    A.clock.advance(1);
    expect(a.offers).toHaveLength(2);
    expect(a.offers[1]).toEqual({ iceRestart: true });
    await net.pump();
    expect(B.peers[0]!.srd).toHaveLength(2); // the callee applied the restart (new ufrag)
    A.clock.advance(7999);
    expect(a.offers).toHaveLength(2);
    A.clock.advance(1);
    expect(a.offers).toHaveLength(3);
    await net.pump();
    A.clock.advance(60_000);
    expect(a.offers).toHaveLength(3); // no third restart
  });

  it('no first-connect restarts once ICE is connected', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('connected');
    A.clock.advance(20_000);
    expect(A.peers[0]!.offers).toHaveLength(1);
    expect(A.mgr.state.slow).toBe(false);
  });

  it('ICE connected but DTLS not done after 8 s: one ICE restart, then the 30 s limit; the diagnostics say dtls-stuck', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('connected', false);
    B.peers[0]!.setIce('connected', false);
    A.clock.advance(7999);
    expect(A.peers[0]!.offers).toHaveLength(1);
    A.clock.advance(1);
    expect(A.peers[0]!.offers).toEqual([{}, { iceRestart: true }]);
    await net.pump();
    expect(A.mgr.state.phase).toBe('connecting');
    A.clock.advance(30_000);
    expect(A.peers[0]!.offers).toHaveLength(2); // only once
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' });
    expect(A.log.recent[0]!.end).toBe('dtls-stuck');
  });

  it('a DTLS handshake that completes in time cancels the stall timer', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('connected', false);
    A.clock.advance(3000);
    A.peers[0]!.setConn('connected');
    A.clock.advance(20_000);
    expect(A.peers[0]!.offers).toHaveLength(1);
    expect(A.mgr.state.phase).toBe('active');
  });
});

/** A previous-version peer, driven by hand: it never sends `v` or `ringing`, and a duplicate offer (same ice-ufrag) KILLS the call, like the old SRD error did. */
function oldCallee(net: Net, A: Side, B: Side) {
  const m = A.sentMessages.at(-1)!;
  const callId = m.body.callId;
  const ch = new CallChannel({ callId, callKey: fromBase64Url(m.body.callKey), role: 'callee', sign: (d) => sign(B.ident.privateKey, d), peerIdentityPub: A.ident.publicRaw, selfDeviceId: 'dev-B', peerDeviceId: 'dev-A' });
  const st = { offers: [] as string[], dupOffers: 0, ignoreOffers: 0, signals: [] as Signal[] };
  const send = async (sig: Signal): Promise<void> => {
    const seen = rxTotal(A);
    A.mgr.onRelay({ fromUser: 'B', callId, blob: await ch.seal(encodeSignal(sig)) });
    await vi.waitFor(() => expect(rxTotal(A)).toBeGreaterThan(seen)); // A opened it
    await tick(2); // and applied it (the apply that follows the open is a few microtasks)
  };
  let n = 0;
  const onFrame = async (blob: Uint8Array): Promise<void> => {
    const sig = decodeSignal(await ch.open(blob));
    if (!sig) return;
    st.signals.push(sig);
    if (sig.t !== 'offer') return;
    if (st.ignoreOffers > 0) {
      st.ignoreOffers--;
      return; // lost in the network
    }
    const u = ufragOf(sig.sdp)!;
    if (st.offers.includes(u)) {
      st.dupOffers++;
      await send({ t: 'hangup' }); // the old client fails the call on a duplicate offer
      return;
    }
    st.offers.push(u);
    await send({ t: 'answer', sdp: `v=0\r\na=ice-ufrag:old${++n}\r\na=fingerprint:sha-256 BB:22\r\n` });
  };
  net.tap = async (f: Frame) => {
    if (f.from === A) await onFrame(f.blob);
    return null;
  };
  return { st, send, accept: () => send({ t: 'accept' }) };
}

describe('mixed versions (old peers)', () => {
  it('NEW caller / OLD callee: never a duplicate offer while the old callee answers promptly, also across ICE restarts and 29 s of checking', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    const old = oldCallee(net, A, B);
    await old.accept();
    await net.pump();
    expect(old.st.offers).toHaveLength(1);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    A.peers[0]!.setIce('checking');
    for (let i = 0; i < 29; i++) {
      A.clock.advance(1000);
      await net.pump();
    }
    expect(old.st.dupOffers).toBe(0); // restarts carry a NEW ice-ufrag: not duplicates
    expect(old.st.offers).toHaveLength(3); // first offer + the 6 s and 14 s restarts
    expect(A.mgr.state.phase).toBe('connecting');
    // the old peer ignores v/ringing/end: the new caller's frames still carry what an old decoder tolerates
    expect(old.st.signals.some((s) => s.t === 'offer' && s.v === 2)).toBe(true);
  });

  it('NEW caller / OLD callee, lost offer: the offer is resent ONLY by the watchdog / duplicate accept, and the old callee (first sight of it) is fine', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    const old = oldCallee(net, A, B);
    old.st.ignoreOffers = 1;
    await old.accept();
    await net.pump();
    expect(old.st.offers).toHaveLength(0);
    A.clock.advance(3000);
    await net.pump();
    expect(old.st.offers).toHaveLength(1);
    expect(old.st.dupOffers).toBe(0);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    A.peers[0]!.setIce('connected');
    // a late duplicate accept of the old callee (it repeats until it has an offer) must not produce another offer
    await old.accept();
    A.clock.advance(15_000);
    await net.pump();
    expect(old.st.dupOffers).toBe(0);
    expect(A.mgr.state.phase).toBe('active');
    expect(old.st.offers).toHaveLength(1);
  });

  it('a duplicate accept while the answer is missing resends the offer, at most once per 2 s (and the watchdog still fires at 3 s)', async () => {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    const old = oldCallee(net, A, B);
    old.st.ignoreOffers = 2; // the first offer and the first resend are lost
    await old.accept();
    await net.pump();
    const sent = (): number => A.log.recent[0]!.tx.offer ?? 0;
    expect(sent()).toBe(1);
    A.clock.advance(1000);
    await old.accept(); // duplicate accept #1: resend
    await net.pump();
    expect(sent()).toBe(2);
    A.clock.advance(500);
    await old.accept(); // duplicate accept #2, 0.5 s after the resend: ignored
    await net.pump();
    expect(sent()).toBe(2);
    A.clock.advance(1500); // 3 s after the first offer: the watchdog resends
    await net.pump();
    expect(sent()).toBe(3);
    expect(old.st.offers).toHaveLength(1);
    expect(old.st.dupOffers).toBe(0);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
  });

  it('OLD caller / NEW callee: no v, no ringing handling needed; the new callee answers and an `ice` frame without `end` works', async () => {
    const { net, A, B } = await pairOfSides();
    const key = new Uint8Array(32).fill(9);
    const callId = 'old-caller-call';
    const ch = new CallChannel({ callId, callKey: key, role: 'caller', sign: (d) => sign(A.ident.privateKey, d), peerIdentityPub: B.ident.publicRaw, selfDeviceId: 'dev-A', peerDeviceId: 'dev-B' });
    B.mgr.onCallMessage({ chatId: 'chat', fromUserId: 'A', callId, callKey: toBase64Url(key), video: false, ts: B.clock.now(), outgoing: false, direct: true });
    const got: Signal[] = [];
    net.tap = async (f: Frame) => {
      const sig = decodeSignal(await ch.open(f.blob));
      if (sig) got.push(sig);
      return null;
    };
    await B.mgr.accept();
    await net.pump();
    expect(got.map((g) => g.t)).toEqual(['ringing', 'accept']);
    const send = async (sig: Signal): Promise<void> => {
      const seen = rxTotal(B);
      B.mgr.onRelay({ fromUser: 'A', callId, blob: await ch.seal(encodeSignal(sig)) });
      await vi.waitFor(() => expect(rxTotal(B)).toBeGreaterThan(seen));
      await tick(2);
    };
    await send({ t: 'offer', sdp: 'v=0\r\na=ice-ufrag:o1\r\na=fingerprint:sha-256 AA:11\r\n' });
    await send({ t: 'ice', c: [{ candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ relay', sdpMid: '0', sdpMLineIndex: 0 }] });
    await net.pump();
    expect(got.some((g) => g.t === 'answer')).toBe(true);
    expect(B.peers[0]!.added).toHaveLength(1);
  });
});

describe('diagnostics recorder never holds addresses, ports, candidates, SDP or ids', () => {
  it('a full fake call: formatDiagnostics() has no IP, no client port, no candidate line, no SDP, no callId/chat/user id', async () => {
    const { net, A, B } = await pairOfSides();
    A.creds = B.creds = { username: '9:x', password: 'p', ttl: 3600, urls: ['turns:turn.secret-host.example:443?transport=tcp', 'turn:198.51.100.7:3478?transport=udp', 'turn:[2001:db8::7]:3478'] };
    await A.mgr.startCall('chat-secret-77', 'B', false);
    net.deliverCallMessage(A, B);
    const callId = A.sentMessages[0]!.body.callId;
    await B.mgr.accept();
    await net.pump();
    const pc = A.peers[0]!;
    pc.onicecandidateerror?.({ errorCode: 701, ...({ errorText: 'secret text', url: 'turn:198.51.100.7:3478', address: '192.168.7.44', port: 54321 } as object) });
    pc.emitCandidate('candidate:1 1 udp 2113937151 192.168.7.44 54321 typ host generation 0');
    pc.emitCandidate('candidate:2 1 udp 41885439 203.0.113.9 51234 typ relay raddr 0.0.0.0 rport 0');
    pc.emitCandidate('candidate:3 1 udp 1 2001:db8::44 40000 typ srflx');
    A.clock.advance(100);
    await net.pump();
    pc.stats = [
      { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
      { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.042 },
      { id: 'L', type: 'local-candidate', candidateType: 'relay', relayProtocol: 'tls', address: '203.0.113.9', ip: '203.0.113.9', port: 51234, url: 'turns:turn.secret-host.example:443' },
      { id: 'R', type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.99', port: 61000 },
      { type: 'inbound-rtp', bytesReceived: 1234 },
    ];
    pc.setIce('checking');
    pc.setIce('connected');
    B.peers[0]!.setIce('connected');
    A.clock.advance(700);
    await tick();
    A.mgr.hangup();
    await net.pump();

    const text = A.log.formatDiagnostics();
    // what it should say
    expect(text).toContain('turns:tcp:443');
    expect(text).toContain('turn:udp:3478');
    expect(text).toContain('relay over tls');
    expect(text).toContain('rtt 42 ms');
    expect(text).toContain('ice errors (codes): 701');
    expect(text).toMatch(/first inbound media: \d+ ms/);
    expect(text).toMatch(/relay gathered at \d+ ms/);
    expect(text).toContain('end=hangup');
    // what it must never contain
    expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/); // IPv4
    expect(text).not.toMatch(/\b[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,}\b/i); // IPv6
    expect(text).not.toMatch(/54321|51234|61000|40000/); // client ports
    expect(text).not.toMatch(/candidate:|typ (host|relay|srflx)|raddr|rport|generation/);
    expect(text).not.toMatch(/v=0|a=ice-ufrag|fingerprint|m=audio/);
    expect(text).not.toContain(callId);
    expect(text).not.toMatch(/chat-secret|secret-host|secret text|dev-/);
    expect(text).not.toMatch(/\b[AB]\b/); // user ids of the fake users
    // the structured getter agrees
    expect(JSON.stringify(A.log.recent)).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b|candidate:|v=0/);
    expect(JSON.stringify(A.log.recent)).not.toContain(callId);
    // the callee's own record is as clean
    expect(B.log.formatDiagnostics()).not.toContain(callId);
  });

  it('keeps only the last 5 calls, in memory', async () => {
    const log = new CallLog(() => 0);
    for (let i = 0; i < 7; i++) log.begin({ outgoing: i % 2 === 0, video: false, mode: 'relay' }).end('hangup');
    expect(log.recent).toHaveLength(5);
    expect(log.formatDiagnostics().match(/^Call \d/gm)).toHaveLength(5);
    log.clear();
    expect(log.formatDiagnostics()).toContain('No calls');
  });

  it('end reasons: no-relay (nothing relayed within 30 s), timeout (relay gathered), ice-failed, declined', async () => {
    const run = async (setup: (A: Side, B: Side) => void, finish: (A: Side) => void): Promise<string | null> => {
      const { net, A, B } = await pairOfSides();
      await ring(net, A, B);
      await B.mgr.accept();
      await net.pump();
      setup(A, B);
      finish(A);
      return A.log.recent[0]!.end;
    };
    expect(await run(() => undefined, (A) => A.clock.advance(31_000))).toBe('no-relay');
    expect(await run((A) => A.peers[0]!.emitCandidate(), (A) => A.clock.advance(31_000))).toBe('timeout');
    expect(await run((A) => A.peers[0]!.emitCandidate(), (A) => A.peers[0]!.setIce('failed'))).toBe('ice-failed');
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    B.mgr.decline();
    await net.pump();
    expect(A.log.recent[0]!.end).toBe('declined');
  });
});

describe('review fixes: stale answers, oversize resends, token hardening', () => {
  /** Connects, then holds back every answer of B so two ICE restarts (6 s, 14 s) are answered late and together. */
  async function twoRestarts(mutateSecond: boolean) {
    const { net, A, B } = await pairOfSides();
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    const callId = A.mgr.state.callId!;
    A.peers[0]!.setIce('checking');
    const held: Uint8Array[] = [];
    net.tap = async (f: Frame) => {
      if (f.from === B && (await net.signalOf(f))?.t === 'answer') {
        held.push(f.blob);
        return null;
      }
      return f.blob;
    };
    A.clock.advance(6000);
    await net.pump();
    expect(held).toHaveLength(1);
    A.clock.advance(8000);
    if (mutateSecond) B.peers[0]!.fingerprint = 'EE:99';
    await net.pump();
    expect(held).toHaveLength(2);
    net.tap = null;
    for (const blob of held) A.mgr.onRelay({ fromUser: 'B', callId, blob });
    return { net, A, B };
  }

  it('answer 1 and answer 2 of two restarts arrive together: the stale one is ignored and the call connects', async () => {
    const { A, B } = await twoRestarts(false);
    await vi.waitFor(() => expect(A.log.recent[0]!.dups.answer).toBe(1));
    expect(A.mgr.state.phase).toBe('connecting');
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
  });

  it('a stale answer with a changed fingerprint still fails the call (the pin check comes first)', async () => {
    const { A } = await twoRestarts(true);
    await vi.waitFor(() => expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' }));
  });

  it('a resend whose localDescription is over the size limit is trimmed (relay candidates kept) instead of being dropped by the receiver', async () => {
    const { net, A, B } = await pairOfSides();
    const lost = dropFirst(net, A, 'offer');
    await ring(net, A, B);
    await B.mgr.accept();
    await net.pump();
    expect(lost.dropped).toBe(1);
    const ld = A.peers[0]!.localDescription!;
    const host = Array.from({ length: 300 }, (_, i) => `a=candidate:${i} 1 udp 2113937151 10.0.${i % 250}.1 ${40000 + i} typ host generation 0`);
    const relay = Array.from({ length: 3 }, (_, i) => `a=candidate:r${i} 1 udp 41885439 203.0.113.${i + 1} 3478 typ relay raddr 0.0.0.0 rport 0`);
    A.peers[0]!.localDescription = { type: ld.type, sdp: `${ld.sdp}${[...host, ...relay].join('\r\n')}\r\n` };
    expect(A.peers[0]!.localDescription!.sdp.length).toBeGreaterThan(20_000);
    A.clock.advance(3000);
    await net.pump();
    const got = B.peers[0]!.remoteDescription!.sdp;
    expect(got.length).toBeLessThanOrEqual(20_000);
    expect(got).toContain('typ relay');
    expect(A.log.recent[0]!.dups.trimmed).toBeGreaterThan(0);
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
  });

  it('address-like strings never enter the recorder as tokens', () => {
    const log = new CallLog(() => 0);
    const rec = log.begin({ outgoing: true, video: false, mode: '10.0.0.1' });
    for (const v of ['1.2.3.4', '10.0.0.1', '::1', '2001:db8::1', 'fe80::1%en0', 'checking']) rec.state('ice', v);
    rec.end('1.2.3.4');
    const text = log.formatDiagnostics();
    expect(text).not.toMatch(/1\.2\.3\.4|10\.0\.0\.1|::1|2001|fe80/);
    expect(text).toContain('ice checking');
  });
});

describe('microphone paused by the phone while the page was in the background', () => {
  const micOf = (s: Side) => s.media[0]!.getAudioTracks()[0]!;

  it('a healthy microphone is left alone', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const before = A.media.length;
    await A.mgr.recoverMic();
    expect(A.media).toHaveLength(before);
  });

  it('an ENDED track is replaced by a fresh capture that is swapped into the sender; the old one is stopped', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const old = micOf(A);
    (old as unknown as FakeTrack).readyState = 'ended';
    const before = A.media.length;
    A.mgr.onVisible();
    await tick(50);
    expect(A.media).toHaveLength(before + 1);
    const fresh = A.media[before]!.getAudioTracks()[0]!;
    expect(A.peers[0]!.senders.find((x) => (x.track as unknown) === fresh)).toBeTruthy();
    expect((old as unknown as FakeTrack).stopped).toBe(true);
    expect(A.mgr.state.localStream?.getAudioTracks()).toContain(fresh);
  });

  it('a track that stays muted is replaced after a short wait, and the user mute choice survives', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.mgr.setMuted(true);
    (micOf(A) as unknown as FakeTrack).muted = true;
    const before = A.media.length;
    const p = A.mgr.recoverMic();
    for (let i = 0; i < 8; i++) {
      await tick(5);
      A.clock.advance(250); // the wait is on the harness clock
    }
    await p;
    await tick(30);
    expect(A.media.length).toBe(before + 1);
    expect(A.media[before]!.getAudioTracks()[0]!.enabled).toBe(false);
  });

  it('getUserMedia refused on return (phone call): nothing breaks, the next return tries again', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    (micOf(A) as unknown as FakeTrack).readyState = 'ended';
    A.mediaError = Object.assign(new Error('busy'), { name: 'NotReadableError' });
    await A.mgr.recoverMic();
    expect(A.mgr.state.phase).toBe('active');
    A.mediaError = null;
    const before = A.media.length;
    await A.mgr.recoverMic();
    expect(A.media.length).toBe(before + 1);
  });
});
