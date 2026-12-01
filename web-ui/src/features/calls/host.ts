import { signal } from '@preact/signals';
import { engine } from '../../app/state';
import { CallChannel } from '../../crypto/calls';
import type { ManagerDeps } from '../../calls/manager';
import { TurnProvider } from '../../calls/turn';
import { rtcSupported } from '../../calls/rtc';
import type { TurnCreds } from '../../calls/types';

/** True when the server answered in STUN-only mode (no TURN, peer-to-peer only). Updated on every credential fetch. */
export const directOnly = signal(false);
/** TURN credentials for the whole session (the server refuses with 404 when neither TURN nor STUN is configured: then calls are hidden). */
export const turnProvider = new TurnProvider(async () => {
  const c = (await engine.turnCredentials()) as TurnCreds;
  directOnly.value = !!c.direct;
  return c;
});
/** False when this browser or this server cannot do calls: the buttons are not rendered at all. */
export const callsAvailable = signal<boolean>(typeof window === 'undefined' || rtcSupported());
/** True while a call is ringing / running (disables the call buttons everywhere). */
export const inCall = signal(false);

export function probeTurn(): void {
  turnProvider.get().catch(() => {
    if (turnProvider.unavailable) {
      callsAvailable.value = false;
      directOnly.value = false;
    }
  });
}

/** Engine side of the manager's dependencies, through the public Engine facade only. */
export function engineDeps(): Pick<ManagerDeps, 'sendCallMessage' | 'sendRelay' | 'makeChannel' | 'turn'> {
  const e = engine;
  return {
    sendCallMessage: (chatId, b) => e.sendCallMessage(chatId, { callId: b.callId, callKey: b.callKey, video: b.video, hb: b.hb }),
    sendRelay: (to, callId, blob) => e.sendCallSignal(to, callId, blob),
    makeChannel: ({ callId, callKey, role, peerUserId }) => {
      const peer = e.peerIdentityPub(peerUserId);
      if (!peer) return null; // unknown or changed identity key: no signed signalling
      return new CallChannel({ callId, callKey, role, sign: (d) => e.signWithIdentity(d), peerIdentityPub: peer.identityPub, selfDeviceId: e.me.deviceId, peerDeviceId: peer.deviceId });
    },
    turn: turnProvider,
  };
}
