/** The lazily loaded transfer runtime: the manager wired to the engine, the connection settings and the browser's WebRTC. */
import { engine } from '../../app/state';
import { CallChannel } from '../../crypto/calls';
import { fromBase64Url, toBase64Url } from '../../crypto/bytes';
import { fallbackEnabled, iceMode } from '../../calls/rtc';
import { turnProvider } from '../calls/host';
import { TransferManager, xferViews } from '../../transfer/manager';
import type { XferPeer } from '../../transfer/types';
import { sanitizeFileName } from '../../media/filename';
import type { SaveSink } from '../../media/filesink';
import type { XferBody } from '../../engine/body';

let mgr: TransferManager | null = null;

function manager(): TransferManager {
  mgr ??= new TransferManager({
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    turn: () => turnProvider.get(),
    stun: (c) => c.stun ?? [],
    // "through the server only" in the call settings means no direct path either; every other choice lets ICE pick the direct path first
    relayOnly: () => iceMode() === 'relay' && !fallbackEnabled(),
    createPeer: (cfg) => new RTCPeerConnection(cfg) as unknown as XferPeer,
    sendRelay: (to, callId, blob) => engine.sendCallSignal(to, callId, blob),
    newIds: () => ({ xferId: toBase64Url(crypto.getRandomValues(new Uint8Array(16))), key: crypto.getRandomValues(new Uint8Array(32)) }),
    toB64: toBase64Url,
    fromB64: fromBase64Url,
    newAttempt: () => toBase64Url(crypto.getRandomValues(new Uint8Array(6))),
    makeChannel: ({ callId, key, role, peerUserId }) => {
      const peer = engine.peerIdentityPub(peerUserId);
      if (!peer) return null; // unknown or changed identity key: nothing is sent or accepted
      return new CallChannel({ callId, callKey: key, role, sign: (d) => engine.signWithIdentity(d), peerIdentityPub: peer.identityPub, selfDeviceId: engine.me.deviceId, peerDeviceId: peer.deviceId });
    },
    sendOffer: (chatId, body) => engine.enqueueBody(chatId, body),
  });
  return mgr;
}

export { xferViews };

export const rtcOk = (): boolean => typeof RTCPeerConnection !== 'undefined' && globalThis.isSecureContext !== false;

export function onRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): Promise<void> {
  return manager().onRelay(f);
}
export function offerFile(chatId: string, peerUserId: string, file: File): Promise<string> {
  return manager().offer(chatId, peerUserId, file, sanitizeFileName(file.name));
}
export function acceptOffer(m: { body: XferBody; senderUserId: string }, sink: SaveSink): boolean {
  return manager().accept(m, sink);
}
export function declineOffer(m: { body: XferBody; senderUserId: string }): void {
  manager().decline(m);
}
export const cancelTransfer = (id: string): void => manager().cancel(id);
export const canServe = (id: string): boolean => manager().canServe(id);
export function shutdown(): void {
  mgr?.shutdown();
  mgr = null;
  xferViews.value = {};
}
