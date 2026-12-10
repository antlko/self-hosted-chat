/**
 * Calls (S7). This module is part of the main bundle and stays tiny: header buttons, the call bubble and the glue that hands
 * engine events to the lazily loaded runtime (./runtime: state machine, WebRTC, call screen, ringtone).
 */
import { effect } from '@preact/signals';
import { boot, engine, tabState } from '../../app/state';
import type { Engine, MessageRecord } from '../../engine';
import { appBanners, bubbleKinds, headerActions } from '../../ui/extensions';
import { CallBanner } from './banner';
import { closeRingNotifications } from './notify';
import { CallBubble } from './CallBubble';
import { CallButtons } from './CallButtons';
import { probeTurn } from './host';
import { forwardCallMessage, forwardConnected, forwardRelay, loadRuntime, peekRuntime, unlockAudio } from './loader';

headerActions.register('calls', 20, CallButtons);
bubbleKinds.register('call', CallBubble);
appBanners.register('call', 10, CallBanner);

let attached: Engine | null = null;
let detach: (() => void) | null = null;

function incomingCall(m: MessageRecord): void {
  const b = m.body;
  if (m.kind !== 'call' || m.outgoing || !b || b.t !== 'call') return;
  forwardCallMessage({ chatId: m.chatId, fromUserId: m.senderUserId, callId: b.callId, callKey: b.callKey, video: b.video, hb: b.hb === 1, ts: m.ts, outgoing: false, direct: engine.getChat(m.chatId)?.kind === 'direct' });
}

/** Messages stored by the first catch-up may have been committed before we subscribed (the app opened from a push): look at the newest few. */
async function scanRecent(e: Engine): Promise<void> {
  const horizon = e.serverNow() - 50_000;
  for (const c of e.listChats()) {
    if (c.kind !== 'direct' || c.state !== 'active' || !c.lastMessage || c.lastMessage.outgoing || c.lastActivityTs < horizon) continue;
    try {
      const page = await e.loadLatest(c.chatId, 4);
      for (const v of page.messages) {
        const b = v.body;
        if (v.kind === 'call' && !v.outgoing && v.ts >= horizon && b && b.t === 'call' && v.senderUserId) {
          forwardCallMessage({ chatId: c.chatId, fromUserId: v.senderUserId, callId: b.callId, callKey: b.callKey, video: b.video, hb: b.hb === 1, ts: v.ts, outgoing: false, direct: true });
        }
      }
    } catch {
      /* the chat is not readable right now */
    }
  }
}

effect(() => {
  const ready = boot.value === 'ready' && tabState.value === 'active';
  if (!ready) {
    detach?.();
    detach = attached = null;
    return;
  }
  if (attached === engine) return;
  attached = engine;
  probeTurn();
  void closeRingNotifications(); // boot: a call notification left over from a push must not outlive its call (a ring found below shows its own)
  void scanRecent(engine);
  const off = engine.subscribe((type, p) => {
    if (type === 'connection' && (p as { state: string }).state === 'connected') {
      void scanRecent(engine);
      forwardConnected();
    }
    else if (type === 'chatDeleted') void import('./infoinstance').then((m) => m.callInfo.forget((p as { chatId: string }).chatId)).catch(() => undefined); // call details of the chat go with it (ADR-009)
    else if (type === 'call' && !(p as { callId: string }).callId.startsWith('xf:')) forwardRelay(p as { fromUser: string; callId: string; blob: Uint8Array });
    else if (type === 'stored') for (const m of (p as { messages: MessageRecord[] }).messages) incomingCall(m);
  });
  const offWipe = engine.onWipe(() => import('./infoinstance').then((m) => m.callInfo.dropAll()));
  // the first tap anywhere unlocks WebAudio (iOS) so an incoming ring can be heard; prefetch the chunk when the browser is idle
  const onTap = (): void => unlockAudio();
  addEventListener('pointerdown', onTap, { once: true, capture: true });
  const idle = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  const h = idle ? idle(() => void loadRuntime().catch(() => undefined), { timeout: 8000 }) : (setTimeout(() => void loadRuntime().catch(() => undefined), 4000) as unknown as number);
  detach = () => {
    off();
    offWipe();
    removeEventListener('pointerdown', onTap, { capture: true });
    (globalThis as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback?.(h);
    void peekRuntime()?.then((r) => r.shutdown()).catch(() => undefined);
  };
});
