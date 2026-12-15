/**
 * Checklist / poll state: the pure state-level reducer (ADR-015, wire: docs/PROTOCOL.md 5i-5l). No I/O, no engine.
 *
 * A card's state is a pure function of the SET of authorized event rows (see slots.ts), so it does not depend on arrival order.
 * Authorization needs the target (author, `shared`, option count), so it runs when a row meets its target: rows whose target is not known
 * yet wait in `pending` (2000 per chat, 100 per sender device, 120 days) and are folded when the target shows up. A target deleted for
 * everyone purges its state and pending rows; later rows for it are dropped.
 */
import type { ArticleBody, ArticleOpBody, PollBody, TodoBody, TodoOpBody, VoteBody } from '../../engine/body';
import { acceptTodoOp, compactStruct, validTodoOp } from './model-todo';
import { acceptVote, validVoteOp } from './model-poll';
import { acceptArticleOp, validArticleOp } from './model-article';
import { MAX_CARDS, MAX_SLOTS, STRUCT_SLOT, capOf, isId, isInt, isUser, putOp, type Card, type Op } from './slots';

export { type Card, type Op } from './slots';

export const MAX_PENDING_ROWS = 2000;
export const MAX_PENDING_PER_DEVICE = 100;
export const MAX_PENDING_AGE_MS = 120 * 24 * 3600 * 1000;
/** Pending rows are sealed on disk: a byte budget keeps a hostile member's large `set` rows from filling the device. */
export const MAX_PENDING_BYTES = 1_048_576;
/** My own queued, unconfirmed events kept for the optimistic view. */
export const MAX_OWN = 40;
/** Virtual seq base of my own queued events (always newer than anything stored). */
export const OWN_SEQ_BASE = 2 ** 40;

export type EventBody = TodoOpBody | VoteBody | ArticleOpBody;

/** A received event row. `device` bounds the pending queue per sender device; `ts` is the server timestamp (ms). */
export interface EventRow {
  seq: number;
  sender: string;
  device: string;
  ts: number;
  body: EventBody;
}
/** My queued, unconfirmed event. */
export interface Own {
  cmid: string;
  /** target clientMsgId */
  id: string;
  body: EventBody;
}

export interface State {
  cards: ReadonlyMap<string, Card>;
  pending: readonly EventRow[];
  /** the catch-up scan covered the chat up to this seq */
  upTo: number;
  /** highest `at` this user sent (or saw sent) in the chat: the next `at` is above it */
  sentAt: number;
  own: readonly Own[];
  /** transient (never stored): a card was evicted while folding, so the catch-up cursor must stay at 0 until a scan rebuilds it */
  evicted?: true;
}
export const EMPTY: State = { cards: new Map(), pending: [], upTo: 0, sentAt: 0, own: [] };

/** What a row needs to know about its target (resolved by the caller from the message store). */
export type Target =
  | { id: string; kind: 'todo'; author: string; body: Pick<TodoBody, 'title' | 'items' | 'shared'> }
  | { id: string; kind: 'poll'; author: string; body: Pick<PollBody, 'q' | 'opts' | 'multi'> }
  | { id: string; kind: 'article'; author: string; body: Pick<ArticleBody, 'title' | 'md'> };

/** null = the target is not known here (yet); 'deleted' = deleted for everyone (state is purged, rows are dropped). */
export type Resolved = Target | null | 'deleted';

// ---- pending -----------------------------------------------------------------------------------------------------------

const utf8 = new TextEncoder();
const rowBytes = (r: EventRow): number => utf8.encode(JSON.stringify(r.body)).length + 80;
/** One sender device may hold at most a quarter of the pending byte budget. */
export const MAX_PENDING_BYTES_PER_DEVICE = MAX_PENDING_BYTES / 4;

/** Enforces age, per-device and total caps and the byte budget (oldest first). Returns the same array when nothing is dropped. */
export function boundPending(rows: readonly EventRow[], now: number): readonly EventRow[] {
  let out = rows.filter((r) => now - r.ts <= MAX_PENDING_AGE_MS);
  const perDev = new Map<string, number>();
  const perDevBytes = new Map<string, number>();
  const keep: EventRow[] = [];
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i]!;
    const n = (perDev.get(r.device) ?? 0) + 1;
    const by = (perDevBytes.get(r.device) ?? 0) + rowBytes(r);
    if (n > MAX_PENDING_PER_DEVICE || by > MAX_PENDING_BYTES_PER_DEVICE) continue; // newest rows of a device win, a flood cannot crowd out the others
    perDev.set(r.device, n);
    perDevBytes.set(r.device, by);
    keep.push(r);
  }
  keep.reverse();
  out = keep;
  if (out.length > MAX_PENDING_ROWS) out = out.slice(out.length - MAX_PENDING_ROWS);
  let bytes = 0;
  const fit: EventRow[] = [];
  for (let i = out.length - 1; i >= 0; i--) {
    bytes += rowBytes(out[i]!);
    if (bytes > MAX_PENDING_BYTES) break;
    fit.push(out[i]!);
  }
  fit.reverse();
  return fit.length === rows.length ? rows : fit;
}

// ---- reducer -----------------------------------------------------------------------------------------------------------

/** Drops the least recently touched cards over the cap. true = something was dropped (the caller resets `upTo` so the next catch-up rebuilds it from the stored rows). */
function evictCards(cards: Map<string, Card>): boolean {
  if (cards.size <= MAX_CARDS) return false;
  for (const [id] of [...cards].sort(([, a], [, b]) => a.touched - b.touched)) {
    if (cards.size <= MAX_CARDS) break;
    cards.delete(id);
  }
  return true;
}

/** Folds one row whose target is known. Returns the same state when the row changes nothing. */
function foldKnown(s: State, row: EventRow, t: Target): State {
  const b = row.body;
  if (b.id !== t.id || b.from !== t.author) return s; // `from` binds the row to the target's real author (as reactions and pins)
  let acc: { slot: string; op: Op } | null = null;
  if (b.t === 'todo_op' && t.kind === 'todo') acc = acceptTodoOp(b, row.sender, row.seq, t, s.cards.get(t.id));
  else if (b.t === 'vote' && t.kind === 'poll') acc = acceptVote(b, row.sender, row.seq, t);
  else if (b.t === 'article_op' && t.kind === 'article') acc = acceptArticleOp(b, row.sender, row.seq, t);
  if (!acc) return s;
  let cur: Card = s.cards.get(t.id) ?? { kind: t.kind, slots: new Map(), touched: 0 };
  if (acc.slot === STRUCT_SLOT && row.sender === t.author && t.kind === 'todo') cur = compactStruct(cur, t);
  const next = putOp(cur, acc.slot, row.sender, acc.op);
  if (!next) return s;
  const cards = new Map(s.cards);
  cards.set(t.id, next);
  return evictCards(cards) ? { ...s, cards, upTo: 0, evicted: true } : { ...s, cards };
}

/** Removes everything held for a target (deleted for everyone). */
export function purge(s: State, id: string): State {
  if (!s.cards.has(id) && !s.pending.some((r) => r.body.id === id) && !s.own.some((o) => o.id === id)) return s;
  const cards = new Map(s.cards);
  cards.delete(id);
  return { ...s, cards, pending: s.pending.filter((r) => r.body.id !== id), own: s.own.filter((o) => o.id !== id) };
}

/**
 * Folds a received row: with its target (authorize + fold), without (kept pending, bounded) or for a deleted target (purged, row dropped).
 * `now` is only used for the pending age bound.
 */
export function applyRow(s: State, row: EventRow, t: Resolved, now: number): State {
  if (!isInt(row.seq) || row.seq < 0 || !isUser(row.sender)) return s;
  if (t === 'deleted') return purge(s, row.body.id);
  if (t === null) {
    if (s.pending.some((r) => r.seq === row.seq && r.device === row.device)) return s;
    const pending = boundPending([...s.pending, row].sort((a, b) => a.seq - b.seq), now);
    return { ...s, pending };
  }
  return foldKnown(s, row, t);
}

/** Folds the pending rows of a target that has just been resolved (ascending seq) and removes them from the queue. */
export function settle(s: State, t: Target | 'deleted', id: string): State {
  const mine = s.pending.filter((r) => r.body.id === id);
  if (!mine.length) return t === 'deleted' ? purge(s, id) : s;
  let next: State = { ...s, pending: s.pending.filter((r) => r.body.id !== id) };
  if (t === 'deleted') return purge(next, id);
  for (const r of mine) next = foldKnown(next, r, t);
  return next;
}

/** `s` with my queued events of the target folded in as virtual newest rows: the optimistic view. Not persisted. */
export function withOwn(s: State, t: Target, me: string): State {
  let next = s;
  s.own.forEach((o, i) => {
    if (o.id === t.id) next = foldKnown(next, { seq: OWN_SEQ_BASE + i, sender: me, device: '', ts: 0, body: o.body }, t);
  });
  return next;
}

/** Highest `at` of my own events present in the state (sent or queued): the next `at` must exceed it. */
export function highestOwnAt(s: State, me: string): number {
  let at = s.sentAt;
  for (const o of s.own) at = Math.max(at, o.body.at);
  for (const c of s.cards.values()) for (const m of c.slots.values()) for (const op of m.get(me) ?? []) at = Math.max(at, op.at);
  return at;
}

// ---- storage form (strictly re-validated) --------------------------------------------------------------------------------

/** Validates a stored event body with the receiver's decoder (injected: this file does not import the engine's runtime). */
export type BodyCheck = (b: unknown) => EventBody | null;

export function serialize(s: State): string {
  return JSON.stringify({
    v: 1,
    cards: [...s.cards].map(([id, c]) => [id, c.kind, c.touched, [...c.slots].map(([slot, m]) => [slot, [...m].map(([sender, ops]) => [sender, ops.map((o) => [o.seq, o.at, o.d])])])]),
    pending: s.pending.map((r) => [r.seq, r.sender, r.device, r.ts, r.body]),
    upTo: s.upTo,
    sentAt: s.sentAt,
    own: s.own,
  });
}

export function parse(text: string, check: BodyCheck): State {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const cards = new Map<string, Card>();
    if (Array.isArray(o.cards)) {
      for (const r of (o.cards as unknown[]).slice(0, MAX_CARDS)) {
        if (!Array.isArray(r) || !isId(r[0]) || (r[1] !== 'todo' && r[1] !== 'poll' && r[1] !== 'article') || !isInt(r[2]) || !Array.isArray(r[3])) continue;
        const kind = r[1] as 'todo' | 'poll' | 'article';
        const valid = kind === 'todo' ? validTodoOp : kind === 'poll' ? validVoteOp : validArticleOp;
        const slots = new Map<string, Map<string, Op[]>>();
        for (const sl of (r[3] as unknown[]).slice(0, MAX_SLOTS)) {
          if (!Array.isArray(sl) || typeof sl[0] !== 'string' || sl[0].length > 16 || !Array.isArray(sl[1])) continue;
          const m = new Map<string, Op[]>();
          for (const se of sl[1] as unknown[]) {
            if (!Array.isArray(se) || !isUser(se[0]) || !Array.isArray(se[1])) continue;
            const ops: Op[] = [];
            for (const p of (se[1] as unknown[]).slice(-capOf(sl[0]))) {
              if (Array.isArray(p) && isInt(p[0]) && p[0] >= 0 && isInt(p[1]) && p[1] >= 0 && valid(sl[0], p[2])) ops.push({ seq: p[0], at: p[1], d: p[2] });
            }
            if (ops.length) m.set(se[0], ops.sort((a, b) => a.seq - b.seq));
          }
          if (m.size) slots.set(sl[0], m);
        }
        if (slots.size) cards.set(r[0], { kind, slots, touched: r[2] });
      }
    }
    const pending: EventRow[] = [];
    if (Array.isArray(o.pending)) {
      for (const p of (o.pending as unknown[]).slice(0, MAX_PENDING_ROWS)) {
        if (!Array.isArray(p) || !isInt(p[0]) || !isUser(p[1]) || typeof p[2] !== 'string' || p[2].length > 64 || !isInt(p[3])) continue;
        const body = check(p[4]);
        if (body) pending.push({ seq: p[0], sender: p[1], device: p[2], ts: p[3], body });
      }
    }
    const own: Own[] = [];
    if (Array.isArray(o.own)) {
      for (const p of (o.own as unknown[]).slice(0, MAX_OWN)) {
        const q = p as Record<string, unknown> | null;
        const body = q ? check(q.body) : null;
        if (q && body && typeof q.cmid === 'string' && q.cmid !== '' && q.cmid.length <= 64 && isId(q.id) && q.id === body.id) own.push({ cmid: q.cmid, id: q.id, body });
      }
    }
    return { cards, pending, upTo: isInt(o.upTo) && o.upTo > 0 ? o.upTo : 0, sentAt: isInt(o.sentAt) && o.sentAt > 0 ? o.sentAt : 0, own };
  } catch {
    return EMPTY;
  }
}
