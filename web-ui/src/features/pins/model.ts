/**
 * Shared pinned messages: data model and the pure ordering rule (ADR-013, wire: docs/PROTOCOL.md 5g). No I/O, no engine.
 * State per chat: one entry per TARGET message. A `pin` row applies iff `rowSeq > entry.rowSeq` AND `at > entry.lastAt[sender]` (the guard is per
 * (sender, target), not per chat: a late retry for pin A must not be dropped after a pin of B). Unpins stay as tombstones.
 */
import type { PinBody } from '../../engine/body';

/** UI limit: pins per chat that a user can create (never auto-unpins). */
export const MAX_PINS = 20;
/** Receiver hard limit on stored entries (tombstones evicted first, then the lowest target seq). */
export const MAX_ENTRIES = 200;
/** Most pending (queued, unconfirmed) own pins kept. */
export const MAX_PENDING = 40;
const MAX_SENDERS = 256;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const isId = (x: unknown): x is string => typeof x === 'string' && UUID_RE.test(x);
export const isUser = (x: unknown): x is string => typeof x === 'string' && USER_RE.test(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);

export interface Entry {
  /** pinned (true) or a tombstone (false) */
  on: boolean;
  /** the target's author, as asserted by the row */
  from: string;
  /** target seq as carried by the row (a hint; the stored seq wins when resolving) */
  tseq: number;
  /** pinner (envelope sender of the applied row) */
  by: string;
  /** seq of the applied row */
  rowSeq: number;
  /** highest `at` seen per sender for THIS target */
  lastAt: ReadonlyMap<string, number>;
}

/** My queued, unconfirmed pin / unpin. */
export interface Pending {
  cmid: string;
  /** target clientMsgId */
  id: string;
  from: string;
  seq: number;
  on: boolean;
  at: number;
}

export interface State {
  entries: ReadonlyMap<string, Entry>;
  /** catch-up scan covered the chat up to this seq */
  upTo: number;
  /** `at` of the last body this device sent for the chat */
  sentAt: number;
  pending: readonly Pending[];
}
export const EMPTY: State = { entries: new Map(), upTo: 0, sentAt: 0, pending: [] };

export interface PinRow {
  seq: number;
  sender: string;
  body: unknown;
}

/** The valid wire body of a row (the engine decoder already enforces this; re-checked because storage and tests can hand in anything). */
export function asPin(b: unknown): PinBody | null {
  if (!b || typeof b !== 'object') return null;
  const o = b as Record<string, unknown>;
  if (o.t !== 'pin' || !isId(o.id) || !isUser(o.from) || !isInt(o.seq) || o.seq < 1 || o.seq > 2147483647 || typeof o.on !== 'boolean' || !isInt(o.at) || o.at < 0) return null;
  return { v: 1, t: 'pin', id: o.id, from: o.from, seq: o.seq, on: o.on, at: o.at };
}

/** Drops entries above MAX_ENTRIES: tombstones first, then pinned ones, lowest target seq first within each group. */
export function evict(entries: Map<string, Entry>): void {
  if (entries.size <= MAX_ENTRIES) return;
  const order = [...entries].sort(([, a], [, b]) => Number(a.on) - Number(b.on) || a.tseq - b.tseq);
  for (const [id] of order) {
    if (entries.size <= MAX_ENTRIES) break;
    entries.delete(id);
  }
}

/**
 * Pure reducer. Returns the same state object when nothing applied. The caller has already dropped rows whose stored target contradicts `from`
 * (that needs the message store; see sync.ts).
 */
export function fold(state: State, row: PinRow): { state: State; applied: boolean } {
  const b = asPin(row.body);
  if (!b || !isInt(row.seq) || row.seq < 0 || !isUser(row.sender)) return { state, applied: false };
  const cur = state.entries.get(b.id);
  if (cur && (row.seq <= cur.rowSeq || b.at <= (cur.lastAt.get(row.sender) ?? -1))) return { state, applied: false };
  const lastAt = new Map(cur?.lastAt ?? []);
  lastAt.set(row.sender, b.at);
  const entries = new Map(state.entries);
  entries.set(b.id, { on: b.on, from: b.from, tseq: b.seq, by: row.sender, rowSeq: row.seq, lastAt });
  evict(entries);
  return { state: { ...state, entries }, applied: true };
}

/** Folds rows in the given order (callers pass ascending seq; the result does not depend on it except through the guard rule). */
export function foldAll(state: State, rows: readonly PinRow[]): { state: State; applied: boolean } {
  let s = state;
  let applied = false;
  for (const r of rows) {
    const x = fold(s, r);
    s = x.state;
    applied ||= x.applied;
  }
  return { state: s, applied };
}

/** The effective on/off of a target: my newest queued pin of it wins over the folded entry. */
export function effectiveOn(state: State, id: string): boolean {
  let best: Pending | undefined;
  for (const p of state.pending) if (p.id === id && (!best || p.at > best.at)) best = p;
  return best ? best.on : (state.entries.get(id)?.on ?? false);
}

export interface EffectivePin {
  id: string;
  from: string;
  tseq: number;
  by: string;
  pending: boolean;
  /** seq of the applied pin row (server order of pinning); my queued pin has none yet: MAX_SAFE_INTEGER */
  rowSeq: number;
  /** `at` of the pin request (the applied row's, or my queued one) */
  at: number;
}

/**
 * "Last pinned first" (ADR-013 amendment 2026-12-14): the bar shows the pin made most recently, not the message with the newest date.
 * Order = my queued (unconfirmed) pins first by `at`, then by the seq of the pin row (the server's order, immune to clock skew), then `at`, then the target seq.
 */
export const byPinRecency = (a: EffectivePin, b: EffectivePin): number => b.rowSeq - a.rowSeq || b.at - a.at || b.tseq - a.tseq || (a.id < b.id ? -1 : 1);

/** Targets that are effectively pinned. Unordered (see `byPinRecency`). */
export function effectivePins(state: State): EffectivePin[] {
  const out: EffectivePin[] = [];
  const seen = new Set<string>();
  for (const p of state.pending) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    if (!effectiveOn(state, p.id)) continue;
    const newest = state.pending.filter((x) => x.id === p.id).reduce((a, x) => (x.at > a.at ? x : a));
    out.push({ id: p.id, from: newest.from, tseq: newest.seq, by: '', pending: true, rowSeq: Number.MAX_SAFE_INTEGER, at: newest.at });
  }
  for (const [id, e] of state.entries) if (e.on && !seen.has(id)) out.push({ id, from: e.from, tseq: e.tseq, by: e.by, pending: false, rowSeq: e.rowSeq, at: e.lastAt.get(e.by) ?? 0 });
  return out;
}

/** The body of my pin / unpin. `at` rises strictly per sender: `lastSentAt` = the highest `at` this user sent or had accepted for the chat. */
export function toBody(t: { id: string; from: string; seq: number }, on: boolean, lastSentAt: number, now: number = Date.now()): PinBody {
  return { v: 1, t: 'pin', id: t.id, from: t.from, seq: t.seq, on, at: Math.max(now, lastSentAt + 1) };
}

// ---- storage form (strictly re-validated) ------------------------------------------------------------------------------

export function serialize(s: State): string {
  return JSON.stringify({
    v: 1,
    entries: [...s.entries].map(([id, e]) => [id, e.on, e.from, e.tseq, e.by, e.rowSeq, [...e.lastAt]]),
    upTo: s.upTo,
    sentAt: s.sentAt,
    pending: s.pending,
  });
}

export function parse(text: string): State {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const entries = new Map<string, Entry>();
    if (Array.isArray(o.entries)) {
      for (const r of o.entries.slice(0, MAX_ENTRIES) as unknown[]) {
        if (!Array.isArray(r) || !isId(r[0]) || typeof r[1] !== 'boolean' || !isUser(r[2]) || !isInt(r[3]) || !isUser(r[4]) || !isInt(r[5]) || !Array.isArray(r[6])) continue;
        const lastAt = new Map<string, number>();
        for (const p of (r[6] as unknown[]).slice(0, MAX_SENDERS)) if (Array.isArray(p) && isUser(p[0]) && isInt(p[1])) lastAt.set(p[0], p[1]);
        entries.set(r[0], { on: r[1], from: r[2], tseq: r[3], by: r[4], rowSeq: r[5], lastAt });
      }
    }
    const pending: Pending[] = [];
    if (Array.isArray(o.pending)) {
      for (const p of (o.pending as unknown[]).slice(0, MAX_PENDING)) {
        const q = p as Record<string, unknown> | null;
        if (q && typeof q.cmid === 'string' && q.cmid !== '' && q.cmid.length <= 64 && isId(q.id) && isUser(q.from) && isInt(q.seq) && typeof q.on === 'boolean' && isInt(q.at)) {
          pending.push({ cmid: q.cmid, id: q.id, from: q.from, seq: q.seq, on: q.on, at: q.at });
        }
      }
    }
    return { entries, upTo: isInt(o.upTo) && o.upTo > 0 ? o.upTo : 0, sentAt: isInt(o.sentAt) && o.sentAt > 0 ? o.sentAt : 0, pending };
  } catch {
    return EMPTY;
  }
}
