import type { CallMessage } from '../../calls/manager';

/** The calls chunk (WebRTC glue, state machine, call screen, ringtone) is loaded on first use and then cached. */
let rt: Promise<typeof import('./runtime')> | null = null;
export function loadRuntime(): Promise<typeof import('./runtime')> {
  rt ??= import('./runtime').catch((e: unknown) => {
    rt = null;
    throw e;
  });
  return rt;
}

export function peekRuntime(): Promise<typeof import('./runtime')> | null {
  return rt;
}

export async function startCall(chatId: string, peerUserId: string, video: boolean): Promise<void> {
  const r = await loadRuntime();
  await r.startCall(chatId, peerUserId, video);
}
// Events are chained so relay frames and call messages reach the runtime in the order the engine emitted them.
let chain: Promise<unknown> = Promise.resolve();
export function forwardRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): void {
  chain = chain.then(() => loadRuntime()).then((r) => r.onRelay(f)).catch(() => undefined);
}
export function forwardCallMessage(m: CallMessage): void {
  chain = chain.then(() => loadRuntime()).then((r) => r.onCallMessage(m)).catch(() => undefined);
}
export function unlockAudio(): void {
  void loadRuntime().then((r) => r.unlockAudio()).catch(() => undefined);
}
