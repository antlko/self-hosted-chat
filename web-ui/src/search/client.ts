import workerUrl from './worker.ts?worker&url';
import { createHandler } from './handler';
import type { IndexClient, Req, Res } from './protocol';
import { IndexError } from './sealer';
import type { IndexStorage } from './storage';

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
        tt?.createPolicy('chat-search-worker', {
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

/** Index in a dedicated Worker (lazy: the worker chunk is only fetched when search starts). */
export function createWorkerClient(): IndexClient & { terminate(): void } {
  const w = new Worker(scriptUrl(workerUrl), { type: 'module' });
  let next = 1;
  const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  w.onmessage = (ev: MessageEvent<Res>) => {
    const p = pending.get(ev.data.id);
    if (!p) return;
    pending.delete(ev.data.id);
    if (ev.data.ok) p.ok(ev.data.value);
    else p.fail(new IndexError((ev.data.code as IndexError['code']) ?? 'CORRUPT', ev.data.message));
  };
  w.onerror = () => {
    for (const p of pending.values()) p.fail(new IndexError('CLOSED', 'search worker failed'));
    pending.clear();
  };
  const call =
    (op: keyof IndexClient) =>
    (...args: unknown[]): Promise<never> =>
      new Promise((ok, fail) => {
        const id = next++;
        pending.set(id, { ok: ok as (v: unknown) => void, fail });
        const req: Req = { id, op, args };
        w.postMessage(req); // the CryptoKey (init) is structured-cloned; it is non-extractable
      });
  const ops = ['init', 'addDocs', 'remove', 'removeChat', 'update', 'flush', 'search', 'matchSeqs', 'ranges', 'coverage', 'stats', 'wipe'] as const;
  const client = Object.fromEntries(ops.map((o) => [o, call(o)])) as unknown as IndexClient;
  return {
    ...client,
    async close() {
      try {
        await call('close')();
      } catch {
        /* worker already gone */
      }
      w.terminate();
    },
    terminate: () => w.terminate(),
  };
}

/** Same API in-process (tests; also used if Workers are unavailable). */
export function createInlineClient(openStorage?: () => Promise<IndexStorage>, now?: () => number): IndexClient {
  return createHandler(openStorage, now);
}
