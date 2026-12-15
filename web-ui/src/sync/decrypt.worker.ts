/// <reference lib="webworker" />
/** Dedicated module worker: runs decrypt jobs posted by `createWorkerDecryptBackend`. Stateless between jobs (see handleDecryptRequest). */
import { type DecryptRequest, handleDecryptRequest } from './decrypt-worker-core';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (ev: MessageEvent<DecryptRequest>) => {
  void handleDecryptRequest(ev.data, (r) => ctx.postMessage(r));
};
