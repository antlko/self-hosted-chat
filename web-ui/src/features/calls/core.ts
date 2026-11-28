import { signal } from '@preact/signals';
import { CallManager } from '../../calls/manager';
import { createPeer, getMedia, iceMode } from '../../calls/rtc';
import { IDLE, type CallState } from '../../calls/types';
import { engineDeps } from './host';
import { recordOutcome } from './log';

/** Reactive view of the manager state for the call screen. */
export const callState = signal<CallState>(IDLE);

let mgr: CallManager | null = null;
export function manager(): CallManager {
  if (!mgr) {
    mgr = new CallManager({
      now: Date.now,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      getMedia,
      createPeer,
      iceMode,
      record: recordOutcome,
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
