/** Call details (ADR-009): the manager samples while active and hands ONE summary per call to saveInfo when it ends. */
import { describe, expect, it } from 'vitest';
import { connect, pairOfSides } from './harness.test-util';

const stats = (inB: number, outB: number, rtt = 0.05): Record<string, unknown>[] => [
  { id: 'T', type: 'transport', selectedCandidatePairId: 'P', dtlsCipher: 'TLS_AES_128_GCM_SHA256', srtpCipher: 'AES_CM_128_HMAC_SHA1_80' },
  { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: rtt },
  { id: 'L', type: 'local-candidate', candidateType: 'relay', relayProtocol: 'udp', address: '203.0.113.7' },
  { id: 'R', type: 'remote-candidate', candidateType: 'relay', address: '198.51.100.9' },
  { id: 'IA', type: 'inbound-rtp', kind: 'audio', bytesReceived: inB, packetsReceived: 50, packetsLost: 0 },
  { id: 'OA', type: 'outbound-rtp', kind: 'audio', bytesSent: outB },
];

describe('call details in the manager', () => {
  it('samples every 2 s while active and saves one summary at hangup', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    expect(A.mgr.state.phase).toBe('active');
    A.peers[0]!.stats = stats(1000, 1000);
    A.clock.advance(2000);
    await net.pump();
    A.peers[0]!.stats = stats(26_000, 11_000, 0.07);
    A.clock.advance(2000);
    await net.pump();
    expect(A.mgr.liveSummary()).toMatchObject({ connected: true, enc: 'yes', end: null, path: 'relay', proto: 'udp' });
    A.clock.advance(1000);
    A.mgr.hangup();
    await net.pump();
    await Promise.resolve();
    expect(A.infos).toHaveLength(1);
    const i = A.infos[0]!;
    expect(i.chatId).toBe('chat');
    expect(i.summary).toMatchObject({ connected: true, enc: 'yes', end: 'hangup', outgoing: true, pinned: true });
    expect(i.summary.rtt?.max).toBe(70);
    expect(i.summary.dur).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(i.summary)).not.toMatch(/203\.0\.113|198\.51\.100/);
  });
  it('the live card can take a sample now', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.peers[0]!.stats = stats(1, 1, 0.03);
    await A.mgr.sample();
    expect(A.mgr.liveSummary()?.rtt?.last).toBe(30);
  });
  it('a declined call and a missed call store nothing (the card shows the calm note)', async () => {
    const { net, A, B } = await pairOfSides();
    await A.mgr.startCall('chat', 'B', false);
    net.deliverCallMessage(A, B);
    B.mgr.decline();
    await net.pump();
    expect(A.infos).toHaveLength(0);
    expect(B.infos).toHaveLength(0);
  });
  it('glare takeover: a session that is no longer the current call does not save a summary with the new call\'s data', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    const m = A.mgr as unknown as { sess: unknown; finish(s: unknown, r: string): void };
    const old = m.sess;
    m.sess = { other: true }; // another call took over; the state (startedAt) now describes it
    m.finish(old, 'hangup');
    await net.pump();
    await Promise.resolve();
    expect(A.infos).toHaveLength(0);
  });
  it('ICE restarts of an active call are counted', async () => {
    const { net, A, B } = await pairOfSides();
    await connect(net, A, B);
    A.peers[0]!.setIce('failed');
    await net.pump();
    expect(A.peers[0]!.offers.at(-1)).toEqual({ iceRestart: true });
    expect(A.mgr.liveSummary()!.restarts).toBe(1);
    expect(B.mgr.liveSummary()!.restarts).toBe(1); // the callee applied the restart offer
  });
});
