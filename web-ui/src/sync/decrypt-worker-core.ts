/** The request/reply protocol between the main thread and the decrypt Worker, and the worker-side handler (also used by tests with a fake Worker). */
import { type DecryptJob, type DecryptResult, runDecryptJob, wipeJob, wipeResult } from './decrypt';

export interface DecryptRequest {
  id: number;
  job: DecryptJob;
}
export type DecryptReply = { id: number; ok: true; result: DecryptResult } | { id: number; ok: false; code: string };

/**
 * Runs one job. `post` must copy its argument synchronously (postMessage / structuredClone do); right after it returns, the worker's own copies of
 * chain state and plaintexts are zeroed, so nothing secret is kept in the worker between jobs.
 */
export async function handleDecryptRequest(req: DecryptRequest, post: (r: DecryptReply) => void): Promise<void> {
  let result: DecryptResult | undefined;
  try {
    result = await runDecryptJob(req.job);
    post({ id: req.id, ok: true, result });
  } catch (e) {
    post({ id: req.id, ok: false, code: e instanceof Error ? e.name : 'ERROR' }); // never the message: it could echo key material
  } finally {
    if (result) wipeResult(result);
    wipeJob(req.job);
  }
}
