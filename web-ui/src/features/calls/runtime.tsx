/** The lazily loaded calls chunk: owns the manager, the call screen overlay, tones and wake lock. */
import { effect } from '@preact/signals';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { CallMessage } from '../../calls/manager';
import { openOverlay } from '../../ui/overlays';
import { CallScreen } from './CallScreen';
import { callState, manager, resetManager } from './core';
import { inCall } from './host';
import { ct } from './strings';
import { startTone, stopTone, unlock } from './ringtone';
import { keepAwake } from './wakelock';

let closeOverlay: (() => void) | null = null;
let wired = false;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function wire(): void {
  if (wired) return;
  wired = true;
  addEventListener('online', () => manager().networkChanged());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') manager().networkChanged();
  });
  effect(() => {
    const s = callState.value;
    const active = s.phase !== 'idle' && s.phase !== 'ended';
    inCall.value = active || s.phase === 'ended';
    keepAwake(active);
    if (s.phase === 'incoming') startTone('incoming');
    else if (s.phase === 'outgoing') startTone('outgoing');
    else stopTone();
    if (active && !closeOverlay) {
      const close = openOverlay({
        id: 'call',
        label: ct(s.video ? 'video' : 'audio'),
        render: () => <CallScreen />,
        onClose: () => {
          closeOverlay = null;
          const m = manager();
          const p = m.state.phase;
          if (p === 'incoming') m.decline();
          else if (p !== 'idle' && p !== 'ended') m.hangup();
          m.dismiss();
        },
      });
      closeOverlay = close;
    }
    if (s.phase === 'idle' && closeOverlay) {
      const c = closeOverlay;
      closeOverlay = null;
      c();
    }
    if (dismissTimer) clearTimeout(dismissTimer);
    dismissTimer = null;
    if (s.phase === 'ended') {
      // a calm end screen: hang-ups and cancels close at once, everything else stays for a moment
      const quick = s.endReason === 'hangup' || s.endReason === 'missed' || s.endReason === null;
      dismissTimer = setTimeout(() => manager().dismiss(), quick ? 600 : 2600);
    }
  });
}

export function startCall(chatId: string, peerUserId: string, video: boolean): Promise<void> {
  wire();
  unlock();
  if (!engine) {
    toast(ct('unavailable'));
    return Promise.resolve();
  }
  return manager().startCall(chatId, peerUserId, video);
}
export function onRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): void {
  wire();
  manager().onRelay(f);
}
export function onCallMessage(m: CallMessage): void {
  wire();
  manager().onCallMessage(m);
}
export function unlockAudio(): void {
  unlock();
}
export function shutdown(): void {
  resetManager();
}
