/**
 * Own-message tick state machine (docs/ARCHITECTURE.md section 3, BACKEND.md "Cursors").
 *   pending   clock: still in the outbox (never acked)
 *   failed    outbox item the server rejected permanently, or gave up on
 *   sent      1 check: server assigned a seq
 *   delivered 2 grey: every eligible other member has delivered_seq >= seq
 *   read      2 accent: any eligible other member has read_seq >= seq
 * Eligible = not me, not left, and joinedSeq < seq (a later joiner's cursors start at joinedSeq and must not count).
 */
export type OutgoingStatus = 'pending' | 'failed' | 'sent' | 'delivered' | 'read';

export interface StatusMember {
  userId: string;
  joinedSeq: number;
  deliveredSeq: number;
  readSeq: number;
  left: boolean;
}

export function outgoingStatus(seq: number | null, members: readonly StatusMember[], selfUserId: string, outboxState?: 'pending' | 'failed'): OutgoingStatus {
  if (seq === null) return outboxState === 'failed' ? 'failed' : 'pending';
  const eligible = members.filter((m) => m.userId !== selfUserId && !m.left && m.joinedSeq < seq);
  if (eligible.length === 0) return 'sent';
  if (eligible.some((m) => m.readSeq >= seq)) return 'read';
  if (eligible.every((m) => m.deliveredSeq >= seq)) return 'delivered';
  return 'sent';
}
