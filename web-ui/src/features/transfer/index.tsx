/**
 * Direct file transfer (docs/TRANSFER.md). Small and eager: the chat card and the glue that hands relay frames to the lazy runtime.
 * Everything heavy (sessions, WebRTC) is in ./runtime and loads on first use.
 */
import { effect } from '@preact/signals';
import { boot, engine, tabState } from '../../app/state';
import { isXferCallId } from '../../transfer/proto';
import { lazyBubble } from '../media/LazyBubble';
import { bubbleKinds } from '../../ui/extensions';
import { loadXfer } from './loader';

bubbleKinds.register('xfer', lazyBubble('xfer', () => import('./XferBubble').then((m) => m.XferBubble), () => <span class="ph-box" style={{ blockSize: '56px' }} />));

let attached: unknown = null;
let detach: (() => void) | null = null;
let chain: Promise<unknown> = Promise.resolve();

effect(() => {
  const ready = boot.value === 'ready' && tabState.value === 'active';
  if (!ready) {
    detach?.();
    detach = attached = null;
    return;
  }
  if (attached === engine) return;
  attached = engine;
  const off = engine.subscribe((type, p) => {
    if (type !== 'call') return;
    const f = p as { fromUser: string; callId: string; blob: Uint8Array };
    if (!isXferCallId(f.callId)) return;
    chain = chain.then(() => loadXfer()).then((r) => r.onRelay(f)).catch(() => undefined);
  });
  detach = () => {
    off();
    void chain.then(() => loadXfer()).then((r) => r.shutdown()).catch(() => undefined);
  };
});
