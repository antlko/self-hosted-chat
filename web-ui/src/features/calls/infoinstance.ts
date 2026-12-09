import { onLock } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import type { CallSummary } from '../../calls/callinfo';
import { CallInfoStore, FEATURE } from './infostore';

/** The app's store: sealed with the account key through the engine's public facade. Lazy chunk only. */
export const callInfo = new CallInfoStore({
  seal: (label, plain) => engine.sealForFeature(FEATURE, label, plain),
  open: (label, blob) => engine.openForFeature(FEATURE, label, blob),
});
onLock(() => callInfo.clearMemory());

/** Manager hook: best effort, never throws into the call code. */
export function saveCallInfo(chatId: string, callId: string, summary: CallSummary): void {
  void callInfo.put(chatId, callId, summary).catch(() => undefined);
}
