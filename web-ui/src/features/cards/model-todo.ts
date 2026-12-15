/**
 * Checklist rules (ADR-015, PROTOCOL.md 5j): which `todo_op` rows count, and the card derived from the effective ops. Pure.
 *
 * Slots: one check slot per item (`c:<item>`, the last writer by seq wins, any allowed sender) and one structure slot `s` (`add` / `set` ops, replayed
 * in seq order). Rights: `set` = author only; `check` / `add` = author, or any member when the list is `shared`.
 * `set` keeps the check state of surviving ids, drops removed ones and leaves new ids unchecked. A check counts only for an item incarnation that
 * existed at its seq (an item removed by `set` and added again later starts unchecked). `add` skips colliding ids; the list never exceeds 100 items
 * (an `add` that would overflow adds as many items as fit, in order).
 */
import { MAX_TODO_ITEMS_TOTAL, decodeTodoItems, isItemId, type TodoBody, type TodoItem, type TodoOpBody } from '../../engine/body';
import { MAX_STRUCT_OPS_PER_SENDER, STRUCT_SLOT, senders, type Card, type Op } from './slots';
import type { Target } from './model';

/** `incs` (only on a compaction snapshot, never on the wire): the incarnation seq of each row, so ticks made before the snapshot keep counting. */
export type StructD = { k: 'add'; items: TodoItem[] } | { k: 'set'; title: string; items: TodoItem[]; incs?: Record<string, number> };
export const CHECK = (item: string): string => `c:${item}`;
export const STRUCT = STRUCT_SLOT;

/** The slot and op of an authorized `todo_op` from `sender` for this target, or null (ignored). */
export function acceptTodoOp(b: TodoOpBody, sender: string, seq: number, t: Extract<Target, { kind: 'todo' }>, card?: Card): { slot: string; op: Op } | null {
  const isAuthor = sender === t.author;
  // a non-author sender whose structure log is full is refused (the author is never refused: his log is compacted)
  if (b.op === 'add' && !isAuthor && (card?.slots.get(STRUCT)?.get(sender)?.length ?? 0) >= MAX_STRUCT_OPS_PER_SENDER) return null;
  if (b.op === 'set') return isAuthor ? { slot: STRUCT, op: { seq, at: b.at, d: { k: 'set', title: b.title, items: b.items } satisfies StructD } } : null;
  if (!isAuthor && !t.body.shared) return null;
  if (b.op === 'add') return { slot: STRUCT, op: { seq, at: b.at, d: { k: 'add', items: b.items } satisfies StructD } };
  if (card && overUnknownBudget(card, sender, b.item, t)) return null;
  return { slot: CHECK(b.item), op: { seq, at: b.at, d: b.on } };
}

/** Item ids a sender may tick without the list ever having introduced them (a tick that overtook its `add`); beyond it a member cannot fill the card's slots with junk ids. */
export const MAX_UNKNOWN_ITEM_SLOTS = 20;

/** Every id the list has introduced: the sent rows plus every accepted `add` / `set`. */
function introduced(card: Card, t: Extract<Target, { kind: 'todo' }>): Set<string> {
  const ids = new Set(t.body.items.map((i) => i.id));
  for (const l of card.slots.get(STRUCT)?.values() ?? []) for (const op of l) for (const i of (op.d as StructD).items) ids.add(i.id);
  return ids;
}
function overUnknownBudget(card: Card, sender: string, item: string, t: Extract<Target, { kind: 'todo' }>): boolean {
  const known = introduced(card, t);
  if (known.has(item)) return false;
  let n = 0;
  for (const [slot, m] of card.slots) if (slot.startsWith('c:') && !known.has(slot.slice(2)) && m.has(sender) && slot !== CHECK(item)) n++;
  return n >= MAX_UNKNOWN_ITEM_SLOTS;
}

/** Storage-form check of an op payload (slot names are `c:<item>` or `s`). */
export function validTodoOp(slot: string, d: unknown): boolean {
  if (slot === STRUCT) {
    const o = d as { k?: unknown; title?: unknown; items?: unknown } | null;
    if (!o || typeof o !== 'object') return false;
    if (o.k === 'add') return decodeTodoItems(o.items, 10) !== null;
    const incs = (o as { incs?: unknown }).incs;
    const incsOk = incs === undefined || (!!incs && typeof incs === 'object' && Object.entries(incs).every(([k, v]) => isItemId(k) && Number.isSafeInteger(v)));
    return o.k === 'set' && typeof o.title === 'string' && o.title.length <= 200 && decodeTodoItems(o.items, MAX_TODO_ITEMS_TOTAL) !== null && incsOk;
  }
  return slot.startsWith('c:') && isItemId(slot.slice(2)) && typeof d === 'boolean';
}

export interface TodoItemView {
  id: string;
  text: string;
  checked: boolean;
  /** who made it checked (userId); only when checked */
  by?: string;
}
export interface TodoView {
  title: string;
  items: TodoItemView[];
  done: number;
  total: number;
}

/** The checklist as it stands: the sent body plus the effective ops of `card` (absent = none). */
type Row = { id: string; text: string; inc: number };
/** Replays structure ops (ascending seq) on the sent rows. */
function replay(body: Pick<TodoBody, 'title' | 'items'>, structs: readonly { seq: number; d: StructD }[]): { title: string; list: Row[] } {
  let title = body.title;
  let list: Row[] = body.items.map((i) => ({ id: i.id, text: i.text, inc: 0 }));
  for (const s of structs) {
    if (s.d.k === 'set') {
      const old = new Map(list.map((i) => [i.id, i.inc] as const));
      const incs = s.d.incs;
      list = s.d.items.map((i) => ({ id: i.id, text: i.text, inc: incs?.[i.id] ?? old.get(i.id) ?? s.seq }));
      title = s.d.title;
    } else {
      const have = new Set(list.map((i) => i.id));
      for (const i of s.d.items) {
        if (list.length >= MAX_TODO_ITEMS_TOTAL) break;
        if (have.has(i.id)) continue;
        have.add(i.id);
        list.push({ id: i.id, text: i.text, inc: s.seq });
      }
    }
  }
  return { title, list };
}
const effectiveStructs = (card: Card | undefined): { seq: number; d: StructD }[] => {
  const structs: { seq: number; d: StructD }[] = [];
  for (const [, ops] of senders(card, STRUCT)) for (const op of ops) structs.push({ seq: op.seq, d: op.d as StructD });
  return structs.sort((a, b) => a.seq - b.seq);
};

/**
 * The author's structure log is full: everything up to the author's op `KEEP_NEWEST` places from the end is folded into ONE snapshot `set`
 * (same result when replayed, ticks keep their incarnations) that replaces those ops of every sender. The author is never locked out.
 */
export const KEEP_NEWEST = 50;
export function compactStruct(card: Card, t: Extract<Target, { kind: 'todo' }>): Card {
  const mine = card.slots.get(STRUCT)?.get(t.author);
  if (!mine || mine.length < MAX_STRUCT_OPS_PER_SENDER) return card;
  const cut = mine[mine.length - KEEP_NEWEST - 1]!.seq;
  const { title, list } = replay(t.body, effectiveStructs(card).filter((s) => s.seq <= cut));
  const snap: StructD = { k: 'set', title, items: list.map((i) => ({ id: i.id, text: i.text })), incs: Object.fromEntries(list.map((i) => [i.id, i.inc])) };
  const bySender = new Map<string, readonly import('./slots').Op[]>();
  for (const [s, ops] of card.slots.get(STRUCT)!) {
    const kept = ops.filter((o) => o.seq > cut);
    bySender.set(s, s === t.author ? [{ seq: cut, at: 0, d: snap }, ...kept] : kept);
  }
  const slots = new Map(card.slots);
  slots.set(STRUCT, bySender);
  return { ...card, slots };
}

/** The checklist as it stands: the sent body plus the effective ops of `card` (absent = none). */
export function deriveTodo(card: Card | undefined, body: Pick<TodoBody, 'title' | 'items'>): TodoView {
  const { title, list } = replay(body, effectiveStructs(card));
  const items: TodoItemView[] = list.map((i) => {
    let best: { seq: number; on: boolean; by: string } | null = null;
    for (const [by, ops] of senders(card, CHECK(i.id))) {
      const last = ops[ops.length - 1]!;
      if (last.seq > i.inc && (!best || last.seq > best.seq)) best = { seq: last.seq, on: last.d === true, by };
    }
    return best?.on ? { id: i.id, text: i.text, checked: true, by: best.by } : { id: i.id, text: i.text, checked: false };
  });
  return { title, items, done: items.filter((i) => i.checked).length, total: items.length };
}
