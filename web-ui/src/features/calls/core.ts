import { signal } from '@preact/signals';
import { engine } from '../../app/state';
import { callLog } from '../../calls/calllog';
import { CallManager } from '../../calls/manager';
import { createPeer, fallbackEnabled, getMedia as rawGetMedia, iceMode, type GetMedia } from '../../calls/rtc';
import { IDLE, type CallState } from '../../calls/types';
import { hintAudioSession } from './audio';
import { engineDeps } from './host';
import { saveCallInfo } from './infoinstance';
import { hasOutcome, recordOutcome } from './log';

/** getUserMedia with the audio-session hint set first (feature-detected, never throws). */
const getMedia: GetMedia = (video, facing, audio) => {
  hintAudioSession();
  return rawGetMedia(video, facing, audio);
};

/** Reactive view of the manager state for the call screen. */
export const callState = signal<CallState>(IDLE);

let mgr: CallManager | null = null;
export function manager(): CallManager {
  if (!mgr) {
    mgr = new CallManager({
      now: Date.now,
      serverNow: () => engine?.serverNow?.() ?? Date.now(),
      known: hasOutcome,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      getMedia,
      createPeer,
      iceMode,
      fallback: fallbackEnabled,
      record: recordOutcome,
      log: callLog,
      saveInfo: saveCallInfo,
      ...engineDeps(),
    });
    mgr.subscribe((s) => {
      callState.value = s;
    });
  }
  return mgr;
}
export function resetManager(): void {
  mgr?.shutdown();
  mgr = null;
  callState.value = IDLE;
}
