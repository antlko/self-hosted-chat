/** Switching the camera on in the middle of a call that began as audio (either side), and what happens when it cannot work. */
import { describe, expect, it } from 'vitest';
import { FakeStream, type FakePeer, type Side, connect, pairOfSides } from './harness.test-util';

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
const videoTrackOf = (s: Side) => s.mgr.state.localStream?.getVideoTracks()[0] ?? null;
/** What the browser does when a video section arrives in an applied offer: ontrack. */
const remoteVideoArrives = (p: FakePeer): void => p.ontrack?.({ track: { kind: 'video' } as MediaStreamTrack, streams: [new FakeStream() as unknown as MediaStream] });

async function audioCall() {
  const t = await pairOfSides();
  await connect(t.net, t.A, t.B);
  expect(t.A.mgr.state.phase).toBe('active');
  expect(t.B.mgr.state.video).toBe(false);
  return t;
}
const offersOf = (s: Side) => s.peers[0]!.offers;

describe('camera switched on during an audio call', () => {
  it('camera off/on is announced: the peer drops the black picture and shows the avatar again', async () => {
    const { net, A, B } = await audioCall();
    expect(await A.mgr.enableCamera()).toBe(true);
    await net.pump();
    remoteVideoArrives(B.peers[0]!);
    expect(B.mgr.state.remoteCamOff).toBe(false);
    A.mgr.setCameraOff(true);
    await net.pump();
    expect(B.mgr.state.remoteCamOff).toBe(true);
    A.mgr.setCameraOff(false);
    await net.pump();
    expect(B.mgr.state.remoteCamOff).toBe(false);
  });

  it('caller: asks for the camera ALONE (no second microphone), adds the track and sends an offer that restarts ICE', async () => {
    const { net, A, B } = await audioCall();
    const before = offersOf(A).length;
    expect(await A.mgr.enableCamera()).toBe(true);
    await net.pump();
    expect(A.mediaAsks.at(-1)).toEqual({ video: true, audio: false });
    expect(A.mgr.state).toMatchObject({ video: true, cameraOff: false });
    expect(videoTrackOf(A)).not.toBeNull();
    expect(A.peers[0]!.transceivers.some((t) => t.kind === 'video')).toBe(true);
    expect(offersOf(A).length).toBe(before + 1);
    expect(offersOf(A).at(-1)).toEqual({ iceRestart: true });
    expect(B.peers[0]!.srd.filter((x) => x.type === 'offer')).toHaveLength(2); // the callee applied the second offer
    // the callee sees the video section arrive: it is a video call for it too, and it has no camera of its own yet
    remoteVideoArrives(B.peers[0]!);
    expect(B.mgr.state).toMatchObject({ video: true, cameraOff: true });
  });

  it('callee: sends `video`, the caller adds a receive-only section and offers; the callee track rides the answer', async () => {
    const { net, A, B } = await audioCall();
    const seen: string[] = [];
    net.tap = async (f) => {
      const sig = await net.signalOf(f);
      if (sig) seen.push(`${f.from.id}:${sig.t}`);
      return f.blob;
    };
    const before = offersOf(A).length;
    expect(await B.mgr.enableCamera()).toBe(true);
    await net.pump();
    await tick(60);
    await net.pump();
    expect(seen).toContain('B:video');
    expect(A.peers[0]!.transceivers).toEqual([{ kind: 'video', direction: 'recvonly' }]);
    expect(offersOf(A).length).toBe(before + 1);
    expect(B.peers[0]!.transceivers.some((t) => t.kind === 'video')).toBe(true);
    expect(seen).toContain('B:answer');
    expect(B.peers[0]!.srd.filter((x) => x.type === 'offer')).toHaveLength(2);
    remoteVideoArrives(A.peers[0]!);
    expect(A.mgr.state).toMatchObject({ video: true, cameraOff: true });
  });

  it('a duplicate `video` frame inside a few seconds does not start a second negotiation', async () => {
    const { net, A, B } = await audioCall();
    await B.mgr.enableCamera();
    await net.pump();
    await tick(60);
    const n = offersOf(A).length;
    // the callee's frame arrives again (relay resend)
    const dup = net.queue.length;
    void dup;
    A.clock.advance(1000);
    await (A.mgr as unknown as { apply(s: unknown, sig: unknown): Promise<void> }).apply((A.mgr as unknown as { sess: unknown }).sess, { t: 'video' });
    expect(offersOf(A).length).toBe(n);
  });

  it('a peer that never answers the video request (an old app): after 10 s the camera is switched off again with a note', async () => {
    const { net, A, B } = await audioCall();
    net.tap = async (f) => {
      const sig = await net.signalOf(f);
      return sig?.t === 'video' ? null : f.blob; // an old caller drops the unknown frame
    };
    expect(await B.mgr.enableCamera()).toBe(true);
    const track = videoTrackOf(B)!;
    expect(B.mgr.state.video).toBe(true);
    await net.pump();
    B.clock.advance(10_100);
    expect(B.mgr.state).toMatchObject({ video: false, cameraOff: true, camNotice: 'nopeer' });
    expect((track as unknown as { stopped: boolean }).stopped).toBe(true);
    expect(offersOf(A)).toHaveLength(1); // nothing was renegotiated
    B.clock.advance(6100);
    expect(B.mgr.state.camNotice).toBeNull();
  });

  it('camera refused or missing: the call goes on untouched, with a note', async () => {
    const { A } = await audioCall();
    A.mediaError = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    expect(await A.mgr.enableCamera()).toBe(false);
    expect(A.mgr.state).toMatchObject({ phase: 'active', video: false, camNotice: 'failed' });
    expect(offersOf(A)).toHaveLength(1);
  });

  it('a second tap while the camera is starting, and a tap when the camera already runs, open nothing new', async () => {
    const { net, A } = await audioCall();
    const [r1, r2] = await Promise.all([A.mgr.enableCamera(), A.mgr.enableCamera()]);
    expect([r1, r2].filter(Boolean)).toHaveLength(1);
    await net.pump();
    const asks = A.mediaAsks.length;
    expect(await A.mgr.enableCamera()).toBe(true); // already live: just un-hides
    expect(A.mediaAsks.length).toBe(asks);
  });

  it('only an established call can add a camera', async () => {
    const { A } = await pairOfSides();
    expect(await A.mgr.enableCamera()).toBe(false);
    await A.mgr.startCall('chat', 'B', false);
    expect(await A.mgr.enableCamera()).toBe(false); // still ringing
  });

  it('a request made while another negotiation is running is not lost: one more offer follows', async () => {
    const { net, A } = await audioCall();
    const mgr = A.mgr as unknown as { negotiate(s: unknown, restart: boolean, upgrade?: boolean): Promise<void>; sess: unknown };
    const first = mgr.negotiate(mgr.sess, true, true); // running (awaits createOffer)
    const second = mgr.negotiate(mgr.sess, true, true); // arrives while the first is in flight
    await Promise.all([first, second]);
    await tick(40);
    await net.pump();
    expect(offersOf(A).length).toBeGreaterThanOrEqual(3); // initial + two restarts, the second one was queued
  });

  it('video buttons: setCameraOff(false) on a call without any local video opens the camera', async () => {
    const { net, A } = await audioCall();
    A.mgr.setCameraOff(false);
    await tick(30);
    await net.pump();
    expect(A.mgr.state.video).toBe(true);
    expect(videoTrackOf(A)).not.toBeNull();
  });
});
