/** The lazily loaded calls chunk: owns the manager, the call screen overlay, tones and wake lock. */
import { effect } from '@preact/signals';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { CallMessage } from '../../calls/manager';
import type { CallState } from '../../calls/types';
import { registerBusy } from '../../pwa/busy';
import { openOverlay } from '../../ui/overlays';
import { attachRemote, prepareAudio, releaseAudio, resumeAudio, setCallActive, setNowPlaying } from './audio';
import { bannerAction, callBanner, type BannerInfo } from './banner';
import { CallScreen, END_TEXT } from './CallScreen';
import { callState, manager, resetManager } from './core';
import { inCall } from './host';
import { ct } from './strings';
import { startTone, stopTone, unlock } from './ringtone';
import { screenOff } from './screenoff';
import { closeRingNotifications, showRingNotification } from './notify';
import { keepAwake } from './wakelock';
import './diagnosticsSlot';

/** A silent app update never reloads the page during a call (ringing, connecting, active, reconnecting). */
registerBusy(() => {
  const p = callState.peek().phase;
  return p !== 'idle' && p !== 'ended';
});

let closeOverlay: (() => void) | null = null;
let wired = false;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
/** The call is running but its screen is closed (back / swipe / Escape): a green banner brings it back. Only the red button ends a call. */
let minimized = false;
/** The call whose screen was opened automatically (a minimized call must not reopen itself on every state change). */
let shownFor: string | null = null;

/** Phase seen by the previous effect run (the ring notification follows the incoming phase). */
let lastPhase: CallState['phase'] = 'idle';

const alive = (p: string): boolean => p !== 'idle' && p !== 'ended';

function bannerFor(p: CallState): BannerInfo | null {
  if (!minimized || !alive(p.phase)) return null;
  const kind = p.phase === 'incoming' ? 'incoming' : p.phase === 'outgoing' ? 'outgoing' : p.phase === 'reconnecting' ? 'reconnecting' : p.phase === 'connecting' ? 'connecting' : 'live';
  return { kind, startedAt: p.startedAt, video: p.video };
}
function syncBanner(p: CallState): void {
  const b = bannerFor(p);
  const cur = callBanner.peek();
  if (!b || !cur || b.kind !== cur.kind || b.startedAt !== cur.startedAt || b.video !== cur.video) callBanner.value = b;
}
function setMinimized(v: boolean): void {
  minimized = v;
  syncBanner(callState.peek());
}

function openScreen(): void {
  if (closeOverlay) return;
  const s = callState.peek();
  closeOverlay = openOverlay({
    id: 'call',
    label: ct(s.video ? 'video' : 'audio'),
    render: () => <CallScreen />,
    onClose: () => {
      closeOverlay = null;
      const m = manager();
      const p = m.state.phase;
      if (p === 'ended') m.dismiss();
      else if (alive(p)) {
        // Back / swipe / Escape: minimize, never hang up or decline. (While the black screen-off layer is up the press was an accident
        // of a cheek or a pocket: bring the call screen straight back, it stays black.)
        if (screenOff.peek()) setTimeout(() => alive(manager().state.phase) && !minimized && openScreen(), 0);
        else setMinimized(true);
      }
    },
  });
  setMinimized(false);
}

/** The banner was tapped. */
function reopen(): void {
  if (!alive(callState.peek().phase)) return;
  openScreen();
}

function wire(): void {
  if (wired) return;
  wired = true;
  bannerAction.open = reopen;
  addEventListener('online', () => manager().networkChanged());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      manager().networkChanged();
      manager().onVisible();
      resumeAudio(); // iOS pauses the sound while the page is in the background
    }
  });
  // a window that gets the focus back after another app was in front (some phones do not fire visibilitychange for that)
  addEventListener('focus', () => {
    if (alive(callState.peek().phase)) {
      manager().onVisible();
      resumeAudio();
    }
  });
  addEventListener('pageshow', () => {
    if (alive(callState.peek().phase)) {
      manager().onVisible();
      resumeAudio();
    }
  });
  effect(() => {
    const s = callState.value;
    const active = alive(s.phase);
    inCall.value = active || s.phase === 'ended';
    keepAwake(active);
    // hidden, or visible but another window has the focus (desktop): the tab's own ringtone is easy to miss
    if (s.phase === 'incoming' && lastPhase !== 'incoming' && (document.visibilityState === 'hidden' || !document.hasFocus())) void showRingNotification();
    else if (s.phase !== 'incoming' && lastPhase === 'incoming') void closeRingNotifications(); // the ring is over: so is its notification
    lastPhase = s.phase;
    if (s.phase === 'incoming') startTone('incoming');
    else if (s.phase === 'outgoing') startTone('outgoing');
    else stopTone();
    // remote sound is owned here, not by the call screen: it keeps playing while the screen is closed
    setCallActive(active);
    setNowPlaying(active ? ct(s.video ? 'video' : 'audio') : null);
    if (!active) releaseAudio();
    else if (s.remoteStream) attachRemote(s.remoteStream);
    if (!active) screenOff.value = false;
    if (active && !closeOverlay && !minimized && shownFor !== s.callId) {
      shownFor = s.callId;
      openScreen();
    }
    if (s.phase === 'idle') {
      shownFor = null;
      minimized = false;
      if (closeOverlay) {
        const c = closeOverlay;
        closeOverlay = null;
        c();
      }
    }
    if (s.phase === 'ended' && minimized) {
      // the screen is closed: say how it ended in one calm line, then the banner goes
      const txt = s.endReason ? END_TEXT[s.endReason] : undefined;
      if (txt) toast(ct(txt));
      minimized = false;
    }
    syncBanner(s);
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
  prepareAudio();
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
export function flushPending(): void {
  manager().flushPending();
}
export function unlockAudio(): void {
  unlock();
  prepareAudio();
}
export function shutdown(): void {
  resetManager();
}
