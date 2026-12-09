import { describe, expect, it } from 'vitest';
import { CallChannel } from '../crypto/calls';
import { Clock, connect, FakePeer, Net, type Side, pairOfSides } from './harness.test-util';
import { encodeSignal } from './signals';
import { sign } from '../crypto/identity';
import { RING_TIMEOUT_MS } from './types';

describe('call state machine', () => {
  it('rings, connects, goes active and ends on hangup for both sides', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', true);
    expect(A.mgr.state.phase).toBe('outgoing');
    expect(A.sentMessages).toHaveLength(1);
    net.deliverCallMessage(A, B);
    expect(B.mgr.state).toMatchObject({ phase: 'incoming', video: true, peerUserId: 'A', outgoing: false });
    await tick();
    expect(B.media).toHaveLength(0); // the microphone is never opened before accept
    expect(B.peers).toHaveLength(1); // pre-warmed connection: no tracks, no description, nothing sent to the peer
    expect(B.peers[0]!.senders).toHaveLength(0);
    expect(B.peers[0]!.localDescription).toBeNull();
    expect(A.peers).toHaveLength(1); // the caller's connection exists from the start of the call too
    await B.mgr.accept();
    await net.pump();
    expect(B.mgr.state.phase).toBe('connecting');
    expect(A.mgr.state.phase).toBe('connecting');
    expect(A.peers[0]!.remoteDescription?.type).toBe('answer');
    expect(B.peers[0]!.remoteDescription?.type).toBe('offer');
    A.peers[0]!.emitCandidate();
    A.clock.advance(100);
    await net.pump();
    expect(B.peers[0]!.added).toHaveLength(1);
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(B.mgr.state.phase).toBe('active');
    expect(A.mgr.state.startedAt).not.toBeNull();
    A.mgr.hangup();
    await net.pump();
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'hangup' });
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'hangup' });
    expect(A.peers[0]!.closed && B.peers[0]!.closed).toBe(true);
    expect(A.media[0]!.tracks.every((t) => t.stopped)).toBe(true);
    expect(B.media[0]!.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('uses relay-only ICE with the TURN credentials', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const cfg = A.peers[0]!.cfg;
    expect(cfg.iceTransportPolicy).toBe('relay');
    expect(cfg.iceServers).toEqual([{ urls: ['turn:t:3478'], username: '1:a', credential: 'p' }]);
  });

  it('decline ends the caller with "declined" and records both sides', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    B.mgr.decline();
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'declined' });
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'declined' });
    expect(A.media[0]!.tracks.every((t) => t.stopped)).toBe(true);
    expect(B.records[0]).toMatchObject({ reason: 'declined', outgoing: false });
  });

  it('one active call at a time: a second startCall is ignored while busy', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    await B.mgr.startCall('chat', 'A', false);
    expect(B.sentMessages).toHaveLength(0);
    expect(B.mgr.state.phase).toBe('active');
  });

  it('answers a call that arrives during another call with busy, leaving the first call untouched', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    A.mgr.onCallMessage({ chatId: 'c', fromUserId: 'B', callId: 'third', callKey: key, video: false, ts: A.clock.now(), outgoing: false, direct: true });
    expect(A.mgr.state.phase).toBe('active');
    expect(A.mgr.state.callId).not.toBe('third');
    await new Promise((r) => setTimeout(r, 20));
    expect(net.queue.some((f) => f.callId === 'third' && f.from === A)).toBe(true); // sealed busy went out
    expect(A.records.find((r) => r.callId === 'third')?.reason).toBe('missed');
  });

  it('the caller of a busy callee ends with "busy"', async () => {
    const { net, A, B } = await pairOfSides();
    await B.mgr.startCall('chat', 'C', false); // B is occupied (ringing someone else)
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    await net.pump();
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'busy' });
    expect(B.mgr.state).toMatchObject({ phase: 'outgoing' });
  });

  it('caller times out after 45 s and cancels the ring; callee misses it', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    A.clock.advance(RING_TIMEOUT_MS + 1);
    await net.pump();
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'noanswer' });
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' }); // from the cancel signal
    expect(B.records[0]).toMatchObject({ reason: 'missed', outgoing: false });
    expect(A.records[0]).toMatchObject({ reason: 'noanswer', outgoing: true });
  });

  it('callee side times out on its own when the cancel is lost', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    net.dropRelay = true;
    B.clock.advance(RING_TIMEOUT_MS + 1);
    expect(B.mgr.state.endReason).toBe('missed');
  });

  it('caller cancel while ringing makes the callee miss it', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    A.mgr.hangup();
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' });
  });

  it('ignores call messages that are old, own or repeated (history, not ringing)', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B, { ts: A.clock.now() - 120_000 });
    expect(B.mgr.state.phase).toBe('idle');
    net.deliverCallMessage(A, B, { outgoing: true });
    expect(B.mgr.state.phase).toBe('idle');
    net.deliverCallMessage(A, B);
    expect(B.mgr.state.phase).toBe('incoming');
    B.mgr.decline();
    net.deliverCallMessage(A, B); // replay of the same message after the call
    B.mgr.dismiss();
    expect(B.mgr.state.phase).toBe('idle');
  });

  it('resolves glare: the smaller callId wins, the other side answers', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    await B.mgr.startCall('chat', 'A', false);
    const a = A.sentMessages[0]!.body.callId;
    const b = B.sentMessages[0]!.body.callId;
    net.deliverCallMessage(A, B);
    net.deliverCallMessage(B, A);
    await net.pump();
    const winner = a < b ? A : B;
    const loser = a < b ? B : A;
    expect(winner.mgr.state.callId).toBe(a < b ? a : b);
    expect(loser.mgr.state.callId).toBe(a < b ? a : b);
    expect(winner.mgr.state.outgoing).toBe(true);
    expect(loser.mgr.state.outgoing).toBe(false);
    expect(loser.media).toHaveLength(1); // reused the microphone, no second prompt
    winner.peers[0]!.emitCandidate();
    winner.clock.advance(100);
    await net.pump();
    winner.peers[0]!.setIce('connected');
    loser.peers.at(-1)!.setIce('connected'); // peers[0] is the abandoned outgoing call's connection (closed)
    expect(loser.peers[0]!.closed).toBe(true);
    expect(winner.mgr.state.phase).toBe('active');
    expect(loser.mgr.state.phase).toBe('active');
  });

  it('shows a permission error and sends nothing when the microphone is refused', async () => {
    const { A } = await pairOfSides();
    A.mediaError = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    await A.mgr.startCall('chat', 'B', false);
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'denied' });
    expect(A.sentMessages).toHaveLength(0);
  });

  it('callee: refused microphone after accept hangs up (not decline): the caller already saw the accept', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    B.mediaError = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    await B.mgr.accept();
    await net.pump();
    expect(B.mgr.state.endReason).toBe('denied');
    expect(A.mgr.state.endReason).toBe('hangup');
    expect(B.peers[0]!.senders).toHaveLength(0); // no tracks were ever added
    expect(B.peers[0]!.closed).toBe(true);
  });

  it('buffers relay frames that arrive before the stored call message', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    const m = A.sentMessages[0]!;
    // B accepted-signal path: simulate a frame sealed by A arriving first
    const ch = new CallChannel({ callId: m.body.callId, callKey: Uint8Array.from(atob(m.body.callKey.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0)), role: 'caller', sign: (d) => sign(A.ident.privateKey, d), peerIdentityPub: B.ident.publicRaw, selfDeviceId: 'dev-A', peerDeviceId: 'dev-B' });
    const blob = await ch.seal(encodeSignal({ t: 'hangup' }));
    B.mgr.onRelay({ fromUser: 'A', callId: m.body.callId, blob });
    await new Promise((r) => setTimeout(r, 10));
    net.deliverCallMessage(A, B);
    await new Promise((r) => setTimeout(r, 30));
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' }); // the early hangup was applied after the key arrived
  });

  it('drops forged, tampered and foreign-key frames without any state change', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const callId = A.mgr.state.callId!;
    const addedBefore = B.peers[0]!.added.length;
    const mallory = (await import('../crypto/identity')).generateIdentity;
    const m = await mallory();
    const key = new Uint8Array(32);
    const forged = new CallChannel({ callId, callKey: key, role: 'caller', sign: (d) => sign(m.privateKey, d), peerIdentityPub: B.ident.publicRaw, selfDeviceId: 'dev-A', peerDeviceId: 'dev-B' });
    B.mgr.onRelay({ fromUser: 'A', callId, blob: await forged.seal(encodeSignal({ t: 'hangup' })) });
    // a tampered real frame
    net.tap = (f) => {
      const b = new Uint8Array(f.blob);
      b[10]! ^= 1;
      return b;
    };
    A.peers[0]!.emitCandidate();
    A.clock.advance(100);
    await net.pump();
    net.tap = null;
    await new Promise((r) => setTimeout(r, 20));
    expect(B.mgr.state.phase).toBe('active');
    expect(B.peers[0]!.added).toHaveLength(addedBefore);
  });

  it('rejects a frame from a different user id', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const sent: Uint8Array[] = [];
    net.tap = (f) => {
      sent.push(f.blob);
      return null;
    };
    A.mgr.hangup();
    await net.pump();
    net.tap = null;
    expect(sent.length).toBeGreaterThan(0);
    B.mgr.onRelay({ fromUser: 'mallory', callId: B.mgr.state.callId!, blob: sent[0]! });
    await new Promise((r) => setTimeout(r, 20));
    expect(B.mgr.state.phase).toBe('active');
  });

  it('fails the call when the peer changes its DTLS fingerprint on an ICE restart', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.peers[0]!.fingerprint = 'EE:99'; // a swapped certificate in the next offer
    B.peers[0]!.setIce('disconnected');
    B.clock.advance(2600);
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' });
  });

  it('shows Reconnecting, restarts ICE (caller offer, callee request) and recovers', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    B.peers[0]!.setIce('disconnected');
    expect(B.mgr.state.phase).toBe('active'); // short blips stay calm
    B.clock.advance(2600);
    expect(B.mgr.state.phase).toBe('reconnecting');
    await net.pump();
    expect(A.peers[0]!.offers.at(-1)).toEqual({ iceRestart: true });
    expect(B.peers[0]!.remoteDescription?.type).toBe('offer');
    B.peers[0]!.setIce('connected');
    expect(B.mgr.state.phase).toBe('active');
    expect(B.mgr.state.startedAt).not.toBeNull();
  });

  it('gives up after 30 s of reconnecting', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.peers[0]!.setIce('failed');
    expect(A.mgr.state.phase).toBe('reconnecting');
    A.clock.advance(31_000);
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' });
    await net.pump();
    expect(B.mgr.state.phase).toBe('ended');
  });

  it('fails when the connection never comes up (30 s)', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    await B.mgr.accept();
    await net.pump();
    A.clock.advance(31_000);
    expect(A.mgr.state.endReason).toBe('failed');
  });

  it('refreshes TURN credentials on long calls: new config + ICE restart', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const before = A.turnFetches;
    A.creds = { username: '9:new', password: 'np', ttl: 3600, urls: ['turn:t:3478'] };
    A.clock.advance(3600 * 500 + 10);
    await net.pump();
    expect(A.turnFetches).toBe(before + 1);
    expect(A.peers[0]!.configs.at(-1)?.iceServers).toEqual([{ urls: ['turn:t:3478'], username: '9:new', credential: 'np' }]);
    expect(A.peers[0]!.offers.at(-1)).toEqual({ iceRestart: true });
    expect(A.mgr.state.phase).toBe('active');
  });

  it('mute, camera and flip act on the local tracks', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B, true);
    A.mgr.setMuted(true);
    expect(A.media[0]!.getAudioTracks()[0]!.enabled).toBe(false);
    A.mgr.setMuted(false);
    expect(A.media[0]!.getAudioTracks()[0]!.enabled).toBe(true);
    A.mgr.setCameraOff(true);
    expect(A.media[0]!.getVideoTracks()[0]!.enabled).toBe(false);
    const old = A.media[0]!.getVideoTracks()[0]!;
    await A.mgr.flipCamera();
    expect(A.mgr.state.facing).toBe('environment');
    expect(old.stopped).toBe(true);
    expect(A.peers[0]!.senders.find((s) => (s.track as unknown as { kind: string }).kind === 'video')!.track).not.toBe(old);
    expect(A.media[0]!.getVideoTracks()[0]!.enabled).toBe(false); // camera-off survives a flip
  });

  it('a hangup while the microphone prompt is open cancels the call without a message', async () => {
    const { A } = await pairOfSides();
    const p = A.mgr.startCall('chat', 'B', false);
    A.mgr.hangup();
    await p;
    expect(A.sentMessages).toHaveLength(0);
    expect(A.media[0]!.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('unused FakePeer export keeps the harness honest', () => {
    expect(new FakePeer({}).closed).toBe(false);
  });
});

describe('offline callee (opened from a push)', () => {
  it('sends a sealed ring frame before the call message, so the server can wake the callee', async () => {
    const { net, A } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    expect(net.queue).toHaveLength(1);
    expect(net.queue[0]!.callId).toBe(A.sentMessages[0]!.body.callId);
  });

  it('a late-opened callee rings for the rest of the 45 s only, and the call then connects', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.queue.length = 0; // the callee was offline: relay frames were dropped
    A.clock.advance(30_000);
    net.deliverCallMessage(A, B, { ts: A.clock.now() - 30_000 }); // catch-up on startup, 30 s old
    expect(B.mgr.state.phase).toBe('incoming');
    B.clock.advance(14_000);
    expect(B.mgr.state.phase).toBe('incoming');
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('connected');
    B.peers[0]!.setIce('connected');
    expect(A.mgr.state.phase).toBe('active');
    expect(B.mgr.state.phase).toBe('active');
  });

  it('a call message older than 45 s never rings', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B, { ts: A.clock.now() - 46_000 });
    expect(B.mgr.state.phase).toBe('idle');
  });

  it('the callee ring times out relative to the message time', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B, { ts: A.clock.now() - 40_000 });
    B.clock.advance(5_100);
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' });
  });
});

describe('abuse limits', () => {
  it('drops call messages of non-direct chats', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B, { direct: false });
    expect(B.mgr.state.phase).toBe('idle');
  });

  it('ignores ring spam from one peer after 3 per minute: no ring, no busy reply, no history entry', async () => {
    const { net, B } = await pairOfSides();
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(3))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const ring = (i: number) => B.mgr.onCallMessage({ chatId: 'c', fromUserId: 'A', callId: `spam${i}`, callKey: key, video: false, ts: B.clock.now(), outgoing: false, direct: true });
    ring(1);
    B.mgr.decline();
    B.mgr.dismiss();
    ring(2);
    B.mgr.decline();
    B.mgr.dismiss();
    ring(3);
    B.mgr.decline();
    B.mgr.dismiss();
    const before = B.records.length;
    ring(4);
    expect(B.mgr.state.phase).toBe('idle');
    expect(B.records.length).toBe(before);
    expect(net.queue.some((f) => f.callId === 'spam4')).toBe(false);
    B.clock.advance(61_000);
    ring(5);
    expect(B.mgr.state.phase).toBe('incoming'); // the window passed
  });

  it('caps buffered early frames per peer', async () => {
    const { A, B } = await pairOfSides();
    for (let i = 0; i < 4; i++) B.mgr.onRelay({ fromUser: 'A', callId: `early${i}`, blob: new Uint8Array(40) });
    await new Promise((r) => setTimeout(r, 20));
    expect((B.mgr as unknown as { early: Map<string, unknown> }).early.size).toBe(2);
    void A;
  });
});

describe('history records', () => {
  it('records the duration of an established call on both sides', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.clock.advance(65_000);
    A.mgr.hangup();
    await net.pump();
    expect(A.records.at(-1)).toMatchObject({ reason: 'hangup', outgoing: true, durationMs: 65_000 });
    expect(B.records.at(-1)).toMatchObject({ reason: 'hangup', outgoing: false, durationMs: 65_000 });
  });
});

describe('STUN-only (direct) mode', () => {
  const direct = { username: '', password: '', ttl: 3600, urls: ['stun:s.example:3478'], direct: true };

  it('builds a credential-free STUN config, forces policy all, and does not restart ICE for credential refresh', async () => {
    const { net, A, B } = await pairOfSides();
    A.creds = B.creds = direct;
    await connect(net, A, B);
    const cfg = A.peers[0]!.cfg;
    expect(cfg.iceTransportPolicy).toBe('all'); // iceMode() says 'relay' in the harness
    expect(cfg.iceServers).toEqual([{ urls: ['stun:s.example:3478'] }]);
    const offers = A.peers[0]!.offers.length;
    const fetches = A.turnFetches;
    A.clock.advance(3600 * 750 + 10);
    await net.pump();
    expect(A.turnFetches).toBe(fetches);
    expect(A.peers[0]!.offers).toHaveLength(offers);
    expect(A.mgr.state.phase).toBe('active');
  });

  it('never connected (30 s): ends as an ordinary failed call, flagged for the plain-language message', async () => {
    const { net, A, B } = await pairOfSides();
    A.creds = B.creds = direct;
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    await B.mgr.accept();
    await net.pump();
    A.clock.advance(31_000);
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed', directFailed: true });
    expect(A.records.at(-1)).toMatchObject({ reason: 'failed', outgoing: true, durationMs: 0 });
  });

  it('ICE "failed" before any media: same flag', async () => {
    const { net, A, B } = await pairOfSides();
    A.creds = B.creds = direct;
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    await B.mgr.accept();
    await net.pump();
    A.peers[0]!.setIce('failed');
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed', directFailed: true });
  });

  it('a call that connected and was then lost keeps the generic message; TURN mode never sets the flag', async () => {
    const { net, A, B } = await pairOfSides();
    A.creds = B.creds = direct;
    await connect(net, A, B);
    A.peers[0]!.setIce('failed');
    A.clock.advance(31_000);
    expect(A.mgr.state).toMatchObject({ endReason: 'failed', directFailed: false });
    const t = await pairOfSides();
    await t.A.mgr.startCall('chat', 'B', false);
    t.net.deliverCallMessage(t.A, t.B);
    await t.B.mgr.accept();
    await t.net.pump();
    t.A.clock.advance(31_000);
    expect(t.A.mgr.state).toMatchObject({ endReason: 'failed', directFailed: false });
  });
});

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('caller liveness (D1)', () => {
  it('(a) an invite with hb and no frame at all ends as missed after 15 s', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    expect(A.sentMessages[0]!.body.hb).toBe(true);
    net.queue.length = 0; // the callee was offline: the ring frame was dropped
    net.deliverCallMessage(A, B, { ts: A.clock.now() - 10_000 });
    expect(B.mgr.state.phase).toBe('incoming');
    B.clock.advance(14_900);
    expect(B.mgr.state.phase).toBe('incoming');
    B.clock.advance(200);
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' });
    expect(B.records.at(-1)).toMatchObject({ reason: 'missed', outgoing: false });
  });

  it('(b) with the caller heartbeats the ring is still alive at 40 s', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    net.queue.length = 0;
    for (let i = 0; i < 8; i++) {
      A.clock.advance(5000);
      await net.pump();
    }
    expect(A.mgr.state.phase).toBe('outgoing');
    expect(B.mgr.state.phase).toBe('incoming');
    // the heartbeat is the existing `ring` signal and stops once the caller hangs up
    A.mgr.hangup();
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'missed' });
  });

  it('(c) an invite without hb (old caller) keeps ringing at 40 s', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.queue.length = 0;
    net.deliverCallMessage(A, B, { hb: undefined });
    B.clock.advance(40_000);
    expect(B.mgr.state.phase).toBe('incoming');
  });

  it('the caller sends a ring every 5 s while ringing and stops after the accept', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    net.queue.length = 0;
    A.clock.advance(5000);
    await tick();
    A.clock.advance(5000);
    await tick();
    expect(net.queue.filter((f) => f.from === A)).toHaveLength(2);
    net.queue.length = 0;
    await B.mgr.accept();
    await net.pump();
    expect(A.mgr.state.phase).toBe('connecting');
    net.queue.length = 0;
    A.clock.advance(20_000);
    await tick();
    const types = await Promise.all(net.queue.filter((f) => f.from === A).map(async (f) => (await net.signalOf(f))?.t));
    expect(types).not.toContain('ring'); // (ICE restarts of the first-connect watchdog are fine)
  });

  it('a ring frame never changes an established call (old callees ignore it too)', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.clock.advance(100);
    await net.pump();
    expect(A.mgr.state.phase).toBe('active');
    expect(B.mgr.state.phase).toBe('active');
  });
});

describe('failed sends (D5, D6)', () => {
  it('D5: offline at the tap on Call ends as failed and queues no invite', async () => {
    const { net, A } = await pairOfSides();
    net.offline = true;
    await A.mgr.startCall('chat', 'B', false);
    expect(A.mgr.state).toMatchObject({ phase: 'ended', endReason: 'failed' });
    expect(A.sentMessages).toHaveLength(0);
    expect(A.media[0]!.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('D6: an accept that could not be sent is resent when the connection is back', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    net.queue.length = 0;
    net.offline = true;
    await B.mgr.accept();
    await tick();
    net.offline = false;
    await net.pump();
    expect(A.mgr.state.phase).toBe('outgoing'); // the accept never left
    B.mgr.flushPending();
    await net.pump();
    expect(A.mgr.state.phase).toBe('connecting');
    expect(B.peers[0]!.remoteDescription?.type).toBe('offer');
  });

  it('D6: the callee repeats accept every 4 s until the offer arrives; a duplicate accept is ignored', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    net.queue.length = 0;
    let dropped = 0;
    net.tap = async (f) => ((await net.signalOf(f))?.t === 'accept' && dropped++ < 1 ? null : f.blob); // the first accept is lost in the network
    await B.mgr.accept();
    await net.pump();
    expect(A.mgr.state.phase).toBe('outgoing');
    B.clock.advance(4000);
    await net.pump();
    expect(A.mgr.state.phase).toBe('connecting');
    expect(B.peers[0]!.remoteDescription?.type).toBe('offer');
    // two accepts in flight at once: the second changes nothing
    const { net: n2, A: A2, B: B2 } = await pairOfSides();
    await A2.mgr.startCall('chat', 'B', false);
    n2.deliverCallMessage(A2, B2);
    n2.queue.length = 0;
    await B2.mgr.accept();
    B2.clock.advance(4000);
    await tick();
    expect(n2.queue.filter((f) => f.from === B2).length).toBeGreaterThanOrEqual(2);
    await n2.pump();
    expect(A2.peers).toHaveLength(1);
    expect(A2.mgr.state.phase).toBe('connecting');
  });

  it('D6: the accept repeat stops once the offer has arrived', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    net.queue.length = 0;
    B.clock.advance(12_000);
    await tick();
    expect(net.queue.filter((f) => f.from === B)).toHaveLength(0);
  });

  it('D6: a hangup that could not be sent reaches the peer after reconnect, but only within 45 s of the end', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    net.offline = true;
    A.mgr.hangup();
    await tick();
    net.offline = false;
    await net.pump();
    expect(B.mgr.state.phase).toBe('active');
    A.mgr.flushPending();
    await net.pump();
    expect(B.mgr.state).toMatchObject({ phase: 'ended', endReason: 'hangup' });

    const t = await pairOfSides();
    await connect(t.net, t.A, t.B);
    t.net.offline = true;
    t.A.mgr.hangup();
    await tick();
    t.net.offline = false;
    t.A.clock.advance(46_000);
    t.A.mgr.flushPending();
    await t.net.pump();
    expect(t.B.mgr.state.phase).toBe('active'); // too old: dropped
  });
});

describe('repeats and clocks (D7, D8, D9, D11)', () => {
  it('D7: a call id that already has an outcome never rings again', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    B.knownIds.add(A.sentMessages[0]!.body.callId);
    net.deliverCallMessage(A, B);
    expect(B.mgr.state.phase).toBe('idle');
  });

  it('D8: freshness uses the server clock: a local clock 60 s ahead still rings, one 60 s behind is not stale', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    B.serverOffset = -60_000; // local clock is a minute ahead of the server
    net.deliverCallMessage(A, B, { ts: B.clock.now() - 60_000 }); // stored just now by the server
    expect(B.mgr.state.phase).toBe('incoming');
    B.mgr.decline();
    B.mgr.dismiss();
    const t = await pairOfSides();
    await t.A.mgr.startCall('chat', 'B', false);
    t.B.serverOffset = 60_000; // local clock is a minute behind
    t.net.deliverCallMessage(t.A, t.B, { ts: t.B.clock.now() + 60_000 });
    expect(t.B.mgr.state.phase).toBe('incoming');
  });

  it('D9: calls the caller cancelled within 10 s do not count against the 3 per minute limit', async () => {
    const { net, A, B } = await pairOfSides();
    for (let i = 0; i < 4; i++) {
      await A.mgr.startCall('chat', 'B', false);
      net.deliverCallMessage(A, B);
      expect(B.mgr.state.phase, `call ${i}`).toBe('incoming');
      A.mgr.hangup();
      await net.pump();
      expect(B.mgr.state.endReason).toBe('missed');
      A.mgr.dismiss();
      B.mgr.dismiss();
    }
  });

  it('D9: the quick-cancel bookkeeping also works with a REAL clock, which moves between two reads', async () => {
    // a clock that ticks 1 ms on every read: the ring is counted with one reading, the session used to remember another one
    class TickingClock extends Clock {
      override now = () => this.t++;
    }
    const net = new Net(new TickingClock());
    const o: { a?: Side; b?: Side } = {};
    o.a = await net.side('A', () => o.b!.ident);
    o.b = await net.side('B', () => o.a!.ident);
    const A = o.a;
    const B = o.b;
    for (let i = 0; i < 4; i++) {
      await A.mgr.startCall('chat', 'B', false);
      net.deliverCallMessage(A, B);
      expect(B.mgr.state.phase, `call ${i}`).toBe('incoming');
      A.mgr.hangup();
      await net.pump();
      A.mgr.dismiss();
      B.mgr.dismiss();
    }
  });

  it('D9: slow cancels (ringing 10 s or more) still count', async () => {
    const { net, A, B } = await pairOfSides();
    for (let i = 0; i < 3; i++) {
      await A.mgr.startCall('chat', 'B', false);
      net.deliverCallMessage(A, B);
      A.clock.advance(11_000);
      await net.pump();
      A.mgr.hangup();
      await net.pump();
      A.mgr.dismiss();
      B.mgr.dismiss();
    }
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    expect(B.mgr.state.phase).toBe('idle');
  });

  it('D11: late frames of a call that already ended are dropped, not kept as early frames', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    const callId = A.sentMessages[0]!.body.callId;
    B.mgr.decline();
    await net.pump();
    B.mgr.dismiss();
    B.mgr.onRelay({ fromUser: 'A', callId, blob: new Uint8Array(40) });
    await tick();
    expect((B.mgr as unknown as { early: Map<string, unknown> }).early.size).toBe(0);
  });
});
