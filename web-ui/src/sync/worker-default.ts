import workerUrl from './decrypt.worker.ts?worker&url';
import { type DecryptBackend, inlineDecryptBackend } from './decrypt';
import { type WorkerLike, createWorkerDecryptBackend } from './worker-backend';

interface TT {
  createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): unknown };
}
let policy: { createScriptURL(u: string): unknown } | null | undefined;
/** The CSP requires Trusted Types for script sinks: the worker URL goes through a policy that only admits same-origin URLs. */
function scriptUrl(u: string): string {
  if (policy === undefined) {
    const tt = (globalThis as { trustedTypes?: TT }).trustedTypes;
    try {
      policy =
        tt?.createPolicy('chat-decrypt-worker', {
          createScriptURL(x) {
            const url = new URL(x, location.href);
            if (url.origin !== location.origin) throw new TypeError('cross-origin worker blocked');
            return url.href;
          },
        }) ?? null;
    } catch {
      policy = null;
    }
  }
  return (policy ? policy.createScriptURL(u) : u) as string;
}

/** Worker + WebCrypto in a worker scope + a same-origin page. False in Node/jsdom and where Workers are blocked. */
export function workerDecryptSupported(): boolean {
  return typeof Worker === 'function' && typeof location !== 'undefined' && typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
}

/** Diagnostic switch for measuring the inline baseline: `localStorage['chat.decrypt'] = 'inline'` (nothing in the UI sets it). */
function diagnosticInline(): boolean {
  try {
    return localStorage.getItem('chat.decrypt') === 'inline';
  } catch {
    return false;
  }
}

/** The app's backend: a lazily started module worker with inline fallback, or plain inline where workers are unavailable. */
export function createDefaultDecryptBackend(): DecryptBackend {
  if (!workerDecryptSupported() || diagnosticInline()) return inlineDecryptBackend;
  return createWorkerDecryptBackend({ create: () => new Worker(scriptUrl(workerUrl), { type: 'module' }) as unknown as WorkerLike });
}
