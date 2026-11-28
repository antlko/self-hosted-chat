/// <reference lib="webworker" />
/** Dedicated worker: owns the index core, the decrypted caches and the CryptoKey. Terminating it forgets everything. */
import { createHandler } from './handler';
import type { Req, Res } from './protocol';

const handler = createHandler();
const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<Req>) => {
  const { id, op, args } = ev.data;
  try {
    const fn = handler[op] as (...a: unknown[]) => Promise<unknown>;
    const value = await fn.apply(handler, args);
    ctx.postMessage({ id, ok: true, value } satisfies Res);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    ctx.postMessage({ id, ok: false, code: typeof err.code === 'string' ? err.code : (e as { name?: string }).name === 'QuotaExceededError' ? 'QUOTA' : 'ERROR', message: err.message ?? String(e) } satisfies Res);
  }
};
