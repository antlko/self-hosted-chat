/**
 * Batch decrypt+verify, shaped to run inside a Worker later: the job and result contain only
 * structured-cloneable data (Uint8Array, numbers, strings), never CryptoKeys or closures.
 * Node tests (and the default build) call `inlineDecryptBackend` on the main thread.
 */
import { CryptoError, ReceiverChain, openMessage } from '../crypto';

export interface DecryptItem {
  seq: number;
  clientMsgId: Uint8Array; // 16
  envelope: Uint8Array;
}

/** All items that belong to one receiver chain: (sender device, skId). */
export interface DecryptGroup {
  senderDev: Uint8Array; // 16
  senderIk: Uint8Array; // 65, TRUSTED identity key (resolved by the caller)
  /** ReceiverChain.serialize() output, already decrypted from the at-rest LDK blob by the caller. */
  chainState: Uint8Array;
  items: DecryptItem[];
}

export interface DecryptJob {
  chatId: Uint8Array; // 16
  groups: DecryptGroup[];
  nowMs: number;
}

export type DecryptOutcome = { seq: number; ok: true; plaintext: Uint8Array } | { seq: number; ok: false; code: string };

export interface DecryptGroupResult {
  /** Updated serialized chain (committed state only; failed messages never advance it). */
  chainState: Uint8Array;
  outcomes: DecryptOutcome[];
}

export interface DecryptResult {
  groups: DecryptGroupResult[];
}

export interface DecryptBackend {
  decryptBatch(job: DecryptJob): Promise<DecryptResult>;
  /** Optional: release any worker (and the key material it may still hold). The backend recreates it lazily when used again. */
  terminate?(): void;
}

/** Zero the secret-carrying buffers of a job (chain state). Only for copies nobody else reads (a Worker's cloned input). */
export function wipeJob(job: DecryptJob): void {
  for (const g of job.groups) {
    g.chainState.fill(0);
    g.senderIk.fill(0);
    for (const it of g.items) it.envelope.fill(0);
  }
}

/** Zero the secret-carrying buffers of a result (updated chain state, plaintexts). Only after the result has been posted (cloned) elsewhere. */
export function wipeResult(res: DecryptResult): void {
  for (const g of res.groups) {
    g.chainState.fill(0);
    for (const o of g.outcomes) if (o.ok) o.plaintext.fill(0);
  }
}

/** Pure function: the body a Worker would run for each posted DecryptJob. */
export async function runDecryptJob(job: DecryptJob): Promise<DecryptResult> {
  const groups: DecryptGroupResult[] = [];
  for (const g of job.groups) {
    const chain = ReceiverChain.deserialize(g.chainState);
    const outcomes: DecryptOutcome[] = [];
    // Counters are consumed in seq order; the chain tolerates reordering anyway (skipped keys).
    for (const it of [...g.items].sort((a, b) => a.seq - b.seq)) {
      try {
        const plaintext = await openMessage({
          senderIkPub: g.senderIk,
          context: { chatId: job.chatId, senderDev: g.senderDev, clientMsgId: it.clientMsgId },
          chain,
          envelope: it.envelope,
          nowMs: job.nowMs,
        });
        outcomes.push({ seq: it.seq, ok: true, plaintext });
      } catch (e) {
        outcomes.push({ seq: it.seq, ok: false, code: e instanceof CryptoError ? e.code : 'INTERNAL' });
      }
    }
    chain.pruneExpired(job.nowMs);
    const chainState = chain.serialize();
    chain.destroy();
    groups.push({ chainState, outcomes });
  }
  return { groups };
}

export const inlineDecryptBackend: DecryptBackend = { decryptBatch: runDecryptJob };
