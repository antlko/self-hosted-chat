import type { DecryptReply, DecryptRequest } from './decrypt-worker-core';
import { handleDecryptRequest } from './decrypt-worker-core';
import type { WorkerLike } from './worker-backend';

export type Mode = 'ok' | 'throw-create' | 'error' | 'silent' | 'garbage';

/** A Worker whose message boundary is real structured cloning, running the very same handler as decrypt.worker.ts. */
export class FakeWorker implements WorkerLike {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessageerror: ((ev: unknown) => void) | null = null;
  terminated = false;
  seen: DecryptRequest[] = [];
  constructor(private readonly mode: Mode) {}
  postMessage(m: DecryptRequest): void {
    const req = structuredClone(m);
    this.seen.push(req);
    if (this.mode === 'silent') return;
    queueMicrotask(() => {
      if (this.mode === 'error') return void this.onerror?.({});
      if (this.mode === 'garbage') return void this.onmessage?.({ data: { id: req.id, ok: true, result: { groups: [] } } });
      void handleDecryptRequest(req, (r: DecryptReply) => {
        if (!this.terminated) this.onmessage?.({ data: structuredClone(r) });
      });
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}
