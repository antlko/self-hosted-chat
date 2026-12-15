/**
 * Poll rules (ADR-015, PROTOCOL.md 5k): which `vote` rows count, and the tally derived from the effective ops. Pure.
 *
 * Slots: `v` (one per voter: the voter's latest effective ballot wins) and `e` (the author's close). Rights: a ballot needs a valid `ch`
 * (unique indexes inside the option count; single-choice at most one); `end` is accepted from the author only. A ballot whose seq is above the
 * earliest effective close is ignored (the close row freezes the poll at its place in server order); `ch: []` takes the vote back.
 */
import type { PollBody, VoteBody } from '../../engine/body';
import { senders, type Card, type Op } from './slots';
import type { Target } from './model';

export const BALLOT = 'v';
export const CLOSE = 'e';

/** Whether `ch` is a legal ballot for the poll (indexes unique and inside the options; single-choice: at most one). */
export function validChoice(ch: readonly number[], poll: Pick<PollBody, 'opts' | 'multi'>): boolean {
  if (ch.length > poll.opts.length || (!poll.multi && ch.length > 1)) return false;
  return new Set(ch).size === ch.length && ch.every((x) => Number.isInteger(x) && x >= 0 && x < poll.opts.length);
}

export function acceptVote(b: VoteBody, sender: string, seq: number, t: Extract<Target, { kind: 'poll' }>): { slot: string; op: Op } | null {
  if ('end' in b) return sender === t.author ? { slot: CLOSE, op: { seq, at: b.at, d: true } } : null;
  return validChoice(b.ch, t.body) ? { slot: BALLOT, op: { seq, at: b.at, d: b.ch } } : null;
}

export function validVoteOp(slot: string, d: unknown): boolean {
  if (slot === CLOSE) return d === true;
  return slot === BALLOT && Array.isArray(d) && d.length <= 10 && d.every((x) => Number.isInteger(x) && x >= 0 && x < 10) && new Set(d as number[]).size === d.length;
}

export interface PollOptView {
  text: string;
  count: number;
  /** voters of this option, in the order they voted */
  voters: string[];
}
export interface PollView {
  opts: PollOptView[];
  /** distinct people who currently have a vote */
  voters: number;
  closed: boolean;
}

/** The poll as it stands: tallies from the effective ballots of `card` (absent = no votes). */
export function derivePoll(card: Card | undefined, body: Pick<PollBody, 'opts'>): PollView {
  let closeSeq = Infinity;
  for (const [, ops] of senders(card, CLOSE)) closeSeq = Math.min(closeSeq, ops[0]!.seq);
  const opts: PollOptView[] = body.opts.map((text) => ({ text, count: 0, voters: [] }));
  const ballots: { seq: number; voter: string; ch: number[] }[] = [];
  for (const [voter, ops] of senders(card, BALLOT)) {
    let last: Op | undefined;
    for (const op of ops) if (op.seq < closeSeq) last = op;
    const ch = last?.d as number[] | undefined;
    if (last && ch && ch.length) ballots.push({ seq: last.seq, voter, ch });
  }
  ballots.sort((a, b) => a.seq - b.seq);
  for (const bl of ballots) {
    for (const i of bl.ch) {
      const o = opts[i];
      if (!o) continue;
      o.count++;
      o.voters.push(bl.voter);
    }
  }
  return { opts, voters: ballots.length, closed: closeSeq !== Infinity };
}

/** The ballot (option indexes) of one voter, `[]` = none; `at` the effective ones only (before a close). */
export function ballotOf(card: Card | undefined, voter: string): number[] {
  let closeSeq = Infinity;
  for (const [, ops] of senders(card, CLOSE)) closeSeq = Math.min(closeSeq, ops[0]!.seq);
  const ops = senders(card, BALLOT).find(([s]) => s === voter)?.[1] ?? [];
  let last: Op | undefined;
  for (const op of ops) if (op.seq < closeSeq) last = op;
  return [...((last?.d as number[] | undefined) ?? [])];
}
