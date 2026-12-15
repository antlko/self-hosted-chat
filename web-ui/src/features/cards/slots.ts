/**
 * Slot storage shared by the checklist and poll models (ADR-015). A card's state is a pure function of the SET of authorized event rows: per slot
 * and per sender the ops are kept sorted by `seq`; the ADR guard ("`at` must exceed the highest `at` already seen from that sender for the slot")
 * is evaluated over that sorted list at read time (`chain`), so arrival order does not matter. Across senders the last writer is the highest `seq`.
 */
export const MAX_SLOTS = 300;
export const MAX_CARD_OPS = 600;
export const MAX_CARDS = 500;
export const MAX_OPS_PER_SENDER_SLOT = 6;
/** The structure slot (`add` / `set`) is a log replayed in order: dropping an old op would lose rows, so it is never trimmed. Each sender may keep this many; further ones are refused. */
export const STRUCT_SLOT = 's';
export const MAX_STRUCT_OPS_PER_SENDER = 100;
/** The article edit slot: every op carries the whole text (up to 50 000 units), so only a few are kept per sender (the newest decides; the older feed the `at` guard). */
export const ARTICLE_SLOT = 'a';
export const MAX_ARTICLE_OPS_PER_SENDER = 3;
export const capOf = (slot: string): number => (slot === STRUCT_SLOT ? MAX_STRUCT_OPS_PER_SENDER : slot === ARTICLE_SLOT ? MAX_ARTICLE_OPS_PER_SENDER : MAX_OPS_PER_SENDER_SLOT);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const isId = (x: unknown): x is string => typeof x === 'string' && UUID_RE.test(x);
export const isUser = (x: unknown): x is string => typeof x === 'string' && USER_RE.test(x);
export const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);

/** One op in a slot: `d` is the validated payload (see model-todo / model-poll). */
export interface Op {
  seq: number;
  at: number;
  d: unknown;
}
/** slot -> sender -> ops ascending by seq. */
export type Slots = ReadonlyMap<string, ReadonlyMap<string, readonly Op[]>>;
export interface Card {
  kind: 'todo' | 'poll' | 'article';
  slots: Slots;
  /** seq of the newest row applied (cards are evicted least recently touched first) */
  touched: number;
}

/**
 * Inserts `op` into the (slot, sender) list sorted by seq; the same seq is ignored; the oldest ops beyond the per-list cap are dropped.
 * Over the card cap the oldest op of any list that has a newer one is dropped first (only the newest op of a list decides the value; the older
 * ones merely feed the `at` guard). null = unchanged (duplicate, older than everything kept, or no room).
 */
export function putOp(card: Card, slot: string, sender: string, op: Op): Card | null {
  const bySender = card.slots.get(slot);
  const list = bySender?.get(sender) ?? [];
  if (list.some((x) => x.seq === op.seq)) return null;
  if (!bySender && card.slots.size >= MAX_SLOTS) return null;
  if (slot === STRUCT_SLOT && list.length >= MAX_STRUCT_OPS_PER_SENDER) return null; // refused, never trimmed
  const next = [...list, op].sort((a, b) => a.seq - b.seq).slice(-capOf(slot));
  if (!next.includes(op)) return null; // older than everything kept
  const slots = new Map(card.slots);
  const m2 = new Map(bySender ?? []);
  m2.set(sender, next);
  slots.set(slot, m2);
  let total = 0;
  for (const [sl, m] of slots) if (sl !== STRUCT_SLOT) for (const l of m.values()) total += l.length;
  while (total > MAX_CARD_OPS) {
    let at: [string, string] | null = null;
    let oldest = Infinity;
    for (const [sl, m] of slots) {
      if (sl === STRUCT_SLOT) continue;
      for (const [se, l] of m) {
        if (l.length > 1 && l[0]!.seq < oldest) {
          oldest = l[0]!.seq;
          at = [sl, se];
        }
      }
    }
    if (!at) return null; // every list is down to its newest op: no room for another slot
    const mm = new Map(slots.get(at[0])!);
    mm.set(at[1], mm.get(at[1])!.slice(1));
    slots.set(at[0], mm);
    total--;
  }
  return { ...card, slots, touched: Math.max(card.touched, op.seq) };
}

/** The effective ops of one sender in one slot (ADR guard evaluated over the seq-sorted list): `at` must exceed every effective earlier op's `at`. */
export function chain(list: readonly Op[] | undefined): Op[] {
  const out: Op[] = [];
  let maxAt = -1;
  for (const op of list ?? []) {
    if (op.at > maxAt) {
      out.push(op);
      maxAt = op.at;
    }
  }
  return out;
}

/** (sender, effective ops) of a slot. */
export function senders(card: Card | undefined, slot: string): [string, Op[]][] {
  const out: [string, Op[]][] = [];
  for (const [s, l] of card?.slots.get(slot) ?? []) {
    const c = chain(l);
    if (c.length) out.push([s, c]);
  }
  return out;
}

