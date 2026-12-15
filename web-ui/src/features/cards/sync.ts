/**
 * Checklists and polls, feature-state layer (ADR-015; wire: docs/PROTOCOL.md 5i-5l). Lazy: loaded with the first card, and by the `stored` filter in
 * index.ts. Public API for the UI (card bubbles, editors, forward):
 *
 *   load(chatId): Promise<Cards>                         the card state of a chat; `Cards` derives a view from a message view (sync, pure)
 *   subscribe(chatId, cb: (c: Cards) => void): () => void   cb at once and whenever any card state of the app changes (re-derive visible cards)
 *   catchUp(chatId): Promise<void>                       chat open: scans stored event rows back to the last scan (<= CATCHUP_CAP rows read)
 *   check(chatId, msg, item, on) / addItems(chatId, msg, texts) / setTodo(chatId, msg, {title, items})   checklist events
 *   vote(chatId, msg, ch) / endPoll(chatId, msg)         poll events
 *   setArticle(chatId, msg, {title, md})                 the author edits an article
 *   retry(chatId)                                        re-queues my refused events (`TodoCardView.failed` / `PollCardView.failed`)
 *
 * `msg` is the MessageView of the card. Every action checks the same rights the receivers check (a refusal here means a receiver would ignore it
 * too) and answers `{ok:true}` also when nothing had to be sent. Errors: NOT_CARD, NOT_SENT (card not sequenced yet), NOT_ALLOWED, CLOSED,
 * BAD_CHOICE, BAD_ARGUMENT, LIMIT, BUSY (40 of my events still queued), NO_CHAT, or an EngineError code (PASSIVE_TAB, CHAT_CLOSED, KEY_CHANGE_BLOCKED...).
 * Feeds (no UI involvement): `applyBatch` (index.ts, engine `stored` event) and `catchUp`. Ordering and rights = model*.ts.
 */
import { effect } from '@preact/signals';
import { lockGeneration } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import { EngineError, newItemId, MAX_TODO_ITEMS_TOTAL, MAX_TODO_ADD, MAX_TODO_TEXT, MAX_TODO_TITLE, MAX_ARTICLE_MD, MAX_ARTICLE_TITLE, type MessageBody, type MessageView, type TodoItem } from '../../engine';
import { cards as store } from './instance';
import type { Card } from './slots';
import { EMPTY, MAX_OWN, applyRow, boundPending, highestOwnAt, purge, settle, withOwn, type EventBody, type EventRow, type Resolved, type State, type Target } from './model';
import { acceptTodoOp, deriveTodo, type TodoView } from './model-todo';
import { acceptArticleOp, deriveArticle } from './model-article';
import { acceptVote, ballotOf, derivePoll, validChoice, type PollOptView } from './model-poll';
import { cardsVersion } from './store';

export type CardResult = { ok: true } | { ok: false; error: string };

/** The part of MessageRecord / MessageView this layer reads. */
export interface FeedRow {
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  senderDevice?: string;
  ts?: number;
  kind: string;
  state: string;
  body: MessageBody | unknown;
}

export interface TodoCardView extends TodoView {
  author: string;
  shared: boolean;
  /** I am the author: the edit menu (`set`) is offered */
  canEdit: boolean;
  /** I may tick items and add rows (author, or any member of a shared list) */
  canTick: boolean;
  /** one of my events is queued, not confirmed yet */
  pending: boolean;
  /** one of my events was refused by the outbox ("Not sent, tap to retry" -> retry()) */
  failed: boolean;
}
export interface PollOptCardView extends PollOptView {
  /** share of the voters (0..100, rounded) */
  pct: number;
  /** I chose this option */
  mine: boolean;
}
export interface PollCardView {
  q: string;
  multi: boolean;
  opts: PollOptCardView[];
  /** distinct people who currently have a vote */
  voters: number;
  closed: boolean;
  author: string;
  /** my current choice (option indexes), [] = none */
  mine: number[];
  /** results are shown after I voted, after the close, and always to the author (ADR-015) */
  showResults: boolean;
  canVote: boolean;
  /** I am the author and the poll is open: "Close poll" */
  canEnd: boolean;
  pending: boolean;
  failed: boolean;
}

export interface ArticleCardView {
  /** the current title and text: the author's newest edit, else what was sent */
  title: string;
  md: string;
  edited: boolean;
  /** I am the author and the article is stored: the edit button is offered */
  canEdit: boolean;
  pending: boolean;
  failed: boolean;
}

/** A read-only snapshot of one chat's card state. Derivations are pure and synchronous. */
export interface Cards {
  /** null: `msg` is not a readable checklist */
  todo(msg: MessageView): TodoCardView | null;
  poll(msg: MessageView): PollCardView | null;
  /** null: `msg` is not a readable article */
  article(msg: MessageView): ArticleCardView | null;
  /** The checklist as a fresh, unchecked copy (title + current rows) for a forward; null when `msg` is not a readable checklist. */
  todoCopy(msg: MessageView): { title: string; items: TodoItem[]; shared: boolean } | null;
}

export const CATCHUP_CAP = 2000;

const me = (): string => engine.me.userId;

/** Target facts of a message view, or null when it is not a readable, stored, undeleted checklist / poll. */
function targetOf(v: MessageView): Target | null {
  if (v.state !== 'ok' || v.deleted || v.seq === null || !v.body) return null;
  const b = v.body;
  if (b.t === 'todo') return { id: v.clientMsgId, kind: 'todo', author: v.senderUserId, body: b };
  if (b.t === 'poll') return { id: v.clientMsgId, kind: 'poll', author: v.senderUserId, body: b };
  if (b.t === 'article') return { id: v.clientMsgId, kind: 'article', author: v.senderUserId, body: b };
  return null;
}

function makeCards(chatId: string, s: State): Cards {
  const me_ = me();
  const failed = (id: string): boolean => s.own.some((o) => o.id === id && store.isFailed(o.cmid));
  const view = (msg: MessageView): { t: Target; st: State } | null => {
    const t = targetOf(msg);
    if (!t) return null;
    if (s.pending.some((r) => r.body.id === t.id)) queueSettle(chatId, msg); // a card whose events arrived first: fold them (persisted shortly)
    return { t, st: withOwn(settle(s, t, t.id), t, me_) };
  };
  return {
    todo(msg) {
      const x = view(msg);
      if (!x || x.t.kind !== 'todo') return null;
      const v = deriveTodo(x.st.cards.get(x.t.id), x.t.body);
      const canEdit = x.t.author === me_;
      return { ...v, author: x.t.author, shared: x.t.body.shared, canEdit, canTick: canEdit || x.t.body.shared, pending: s.own.some((o) => o.id === x.t.id), failed: failed(x.t.id) };
    },
    poll(msg) {
      const x = view(msg);
      if (!x || x.t.kind !== 'poll') return null;
      const card = x.st.cards.get(x.t.id);
      const p = derivePoll(card, x.t.body);
      const mine = ballotOf(card, me_);
      const opts = p.opts.map((o, i) => ({ ...o, pct: p.voters ? Math.round((o.count / p.voters) * 100) : 0, mine: mine.includes(i) }));
      const isAuthor = x.t.author === me_;
      return { q: x.t.body.q, multi: x.t.body.multi, opts, voters: p.voters, closed: p.closed, author: x.t.author, mine, showResults: p.closed || mine.length > 0 || isAuthor, canVote: !p.closed, canEnd: isAuthor && !p.closed, pending: s.own.some((o) => o.id === x.t.id), failed: failed(x.t.id) };
    },
    article(msg) {
      const x = view(msg);
      if (!x || x.t.kind !== 'article') return null;
      const v = deriveArticle(x.st.cards.get(x.t.id), x.t.body, x.t.author);
      return { ...v, canEdit: x.t.author === me_, pending: s.own.some((o) => o.id === x.t.id), failed: failed(x.t.id) };
    },
    todoCopy(msg) {
      const x = view(msg);
      if (!x || x.t.kind !== 'todo') return null;
      const v = deriveTodo(x.st.cards.get(x.t.id), x.t.body);
      return { title: v.title, items: v.items.map((i) => ({ id: i.id, text: i.text })), shared: x.t.body.shared };
    },
  };
}

// ---- read side ---------------------------------------------------------------------------------------------------------

export async function load(chatId: string): Promise<Cards> {
  hook();
  const lock = lockGeneration();
  const s = await store.load(chatId);
  if (lock !== lockGeneration()) return makeCards(chatId, EMPTY);
  return makeCards(chatId, s);
}

export function subscribe(chatId: string, cb: (c: Cards) => void): () => void {
  let live = true;
  let token = 0;
  const off = effect(() => {
    void cardsVersion.value;
    const mine = ++token; // only the latest load result is delivered
    void load(chatId).then((c) => {
      if (live && mine === token) cb(c);
    });
  });
  return () => {
    live = false;
    off();
  };
}

// ---- feeds -------------------------------------------------------------------------------------------------------------

const isEvent = (k: string): boolean => k === 'todo_op' || k === 'vote' || k === 'article_op';
const isTarget = (k: string): boolean => k === 'todo' || k === 'poll' || k === 'article';

/** Resolves a target id from the message store. 'skip': the id belongs to something that is not a checklist / poll (rows for it are ignored). */
async function resolve(chatId: string, id: string): Promise<Resolved | 'skip'> {
  const v = await engine.findMessage(chatId, id).catch(() => null);
  if (!v) return null;
  if (v.deleted) return 'deleted';
  if (v.state !== 'ok') return null;
  if (v.seq === null) return null; // my own card still in the outbox: its events wait
  return targetOf(v) ?? (v.kind === 'todo' || v.kind === 'poll' || v.kind === 'article' ? null : 'skip');
}

/** Pure part of `apply`: folds `events` (ascending) with the resolved targets, settles waiting rows of `settleIds`, clears my confirmed events. */
export function foldBatch(s: State, events: readonly EventRow[], res: ReadonlyMap<string, Resolved | 'skip'>, settleIds: readonly string[], confirmed: ReadonlySet<string>, mineAts: readonly number[], upTo: number, now: number): State {
  let next = s;
  for (const id of settleIds) {
    const t = res.get(id);
    if (t && t !== 'skip') next = settle(next, t, id);
  }
  for (const r of events) {
    const t = res.get(r.body.id);
    if (t === 'skip') continue;
    next = applyRow(next, r, t ?? null, now);
  }
  const own = next.own.filter((o) => !confirmed.has(o.cmid));
  const sentAt = Math.max(next.sentAt, ...mineAts);
  const pending = boundPending(next.pending, now);
  // a card evicted while folding must be rebuilt by the next scan: the cursor stays at 0 whatever this batch covered
  const newUpTo = next.evicted ? 0 : Math.max(next.upTo, upTo);
  if (next === s && own.length === s.own.length && sentAt === s.sentAt && pending === s.pending && newUpTo === s.upTo) return s;
  const out: State = { ...next, own, sentAt, pending, upTo: newUpTo };
  delete out.evicted;
  return out;
}

async function apply(chatId: string, rows: readonly FeedRow[], upTo = 0): Promise<void> {
  const evs = rows.filter((m) => isEvent(m.kind) && m.state === 'ok' && m.seq !== null && m.body);
  const targets = rows.filter((m) => isTarget(m.kind) && m.state === 'ok' && m.seq !== null);
  if (!evs.length && !targets.length && !upTo) return;
  const ids = new Set<string>([...evs.map((m) => (m.body as EventBody).id), ...targets.map((m) => m.clientMsgId)]);
  const res = new Map<string, Resolved | 'skip'>();
  for (const id of ids) res.set(id, await resolve(chatId, id));
  const me_ = me();
  const events: EventRow[] = [];
  for (const m of evs) {
    const b = m.body as EventBody;
    if (b.t !== 'todo_op' && b.t !== 'vote' && b.t !== 'article_op') continue;
    events.push({ seq: m.seq as number, sender: m.senderUserId, device: m.senderDevice ?? m.senderUserId, ts: m.ts ?? 0, body: b });
  }
  const mineAts = events.filter((e) => e.sender === me_).map((e) => e.body.at);
  const confirmed = new Set(evs.map((m) => m.clientMsgId));
  const now = Date.now();
  await store.update(chatId, (s) => {
    const settleIds = targets.map((m) => m.clientMsgId).filter((id) => s.pending.some((r) => r.body.id === id));
    const next = foldBatch(s, events, res, settleIds, confirmed, mineAts, upTo, now);
    return next === s ? null : next;
  });
}

/** Engine `stored` batch (own + incoming, ascending). Rows of other kinds are ignored, so a whole batch can be passed in. */
export async function applyBatch(chatId: string, rows: readonly FeedRow[]): Promise<void> {
  hook();
  await apply(chatId, rows);
  await reconcile(chatId);
}

const scans = new Map<string, Promise<void>>();
/**
 * Chat open: reads the stored event rows newer than the previous scan (at most CATCHUP_CAP rows read, newest first), folds them and records the new
 * `upTo`; drops state of cards deleted meanwhile. Re-running is harmless. Safety net only: the live path is the `stored` feed.
 */
export function catchUp(chatId: string): Promise<void> {
  let p = scans.get(chatId);
  if (!p) {
    p = scan(chatId)
      .catch(() => undefined)
      .finally(() => scans.delete(chatId));
    scans.set(chatId, p);
  }
  return p;
}
async function scan(chatId: string): Promise<void> {
  if (!engine.getChat(chatId)) return;
  hook();
  const lock = lockGeneration();
  await reconcile(chatId);
  const before = await store.load(chatId);
  const { rows, newest, capped } = await engine.scanEvents(chatId, before.upTo, CATCHUP_CAP);
  if (lock !== lockGeneration()) return; // locked while scanning: nothing decrypted is kept
  await apply(chatId, rows, capped ? 0 : newest); // a capped scan skipped older rows: do not mark the chat as covered
  await prune(chatId);
}

/** State of targets that were deleted for everyone while this code was not loaded goes away. */
async function prune(chatId: string): Promise<void> {
  const s = await store.load(chatId);
  const ids = new Set<string>([...s.cards.keys(), ...s.pending.map((r) => r.body.id)]);
  const gone: string[] = [];
  for (const id of ids) if ((await resolve(chatId, id)) === 'deleted') gone.push(id);
  if (gone.length) await store.update(chatId, (cur) => gone.reduce((x, id) => purge(x, id), cur));
}

// ---- my events (queued) --------------------------------------------------------------------------------------------------

let hooked: object | null = null;
/** Once per engine: outbox changes of my queued events and deletions refresh the state. */
function hook(): void {
  if (hooked === engine) return;
  hooked = engine;
  engine.subscribe((type, p) => {
    if (type === 'deleted') {
      const e = p as { chatId: string; clientMsgIds: string[] };
      void store.update(e.chatId, (s) => e.clientMsgIds.reduce((x, id) => purge(x, id), s)).catch(() => undefined);
    } else if (type === 'messages') {
      const e = p as { chatId: string; clientMsgIds: string[] };
      const mine = store.pendingCmids(e.chatId);
      if (mine?.size && e.clientMsgIds.some((id) => mine.has(id))) void reconcile(e.chatId).catch(() => undefined);
    }
  });
}

const settling = new Map<string, MessageView>();
/** A card was read while events for it waited: fold them for good (coalesced; the read itself already derives the folded view). */
function queueSettle(chatId: string, msg: MessageView): void {
  const k = `${chatId}:${msg.clientMsgId}`;
  if (settling.has(k)) return;
  settling.set(k, msg);
  void Promise.resolve().then(async () => {
    settling.delete(k);
    const t = targetOf(msg);
    if (!t) return;
    await store.update(chatId, (s) => (s.pending.some((r) => r.body.id === t.id) ? settle(s, t, t.id) : null));
  });
}

/** Re-derives the state of my queued events from the engine: stored -> folded and cleared, gone (discarded) -> dropped, 'failed' -> retry offered. */
export async function reconcile(chatId: string): Promise<void> {
  const s = await store.load(chatId);
  if (!s.own.length) return;
  const stored: FeedRow[] = [];
  const gone = new Set<string>();
  for (const o of s.own) {
    const v = await engine.findEvent(chatId, o.cmid).catch(() => undefined);
    if (v === undefined) continue; // lookup failed: decide next time
    if (v && v.seq === null) store.setFailed(o.cmid, v.status === 'failed');
    else if (v) stored.push(v);
    else gone.add(o.cmid);
  }
  if (stored.length) await apply(chatId, stored);
  if (gone.size) await store.update(chatId, (cur) => (cur.own.some((o) => gone.has(o.cmid)) ? { ...cur, own: cur.own.filter((o) => !gone.has(o.cmid)) } : null));
}

const chains = new Map<string, Promise<unknown>>();
const one = <T>(chatId: string, f: () => Promise<T>): Promise<T> => {
  const next = (chains.get(chatId) ?? Promise.resolve()).then(f, f);
  chains.set(chatId, next.catch(() => undefined));
  return next;
};
const errOf = (e: unknown): string => (e instanceof EngineError ? e.code : 'SEND_FAILED');

/**
 * Common path of every action: the card must be a stored, readable `kind`; `build` returns the event body (or null = nothing to do, or an error).
 * The event is queued through the outbox, then recorded as mine (optimistic view) until its stored row folds.
 */
async function act(
  chatId: string,
  msg: MessageView,
  kind: 'todo' | 'poll' | 'article',
  build: (t: Target, st: State, at: number) => { body: Record<string, unknown> } | { error: string } | null,
): Promise<CardResult> {
  return one(chatId, async () => {
    if (!engine.getChat(chatId)) return { ok: false, error: 'NO_CHAT' };
    if (msg.chatId !== chatId || msg.kind !== kind || msg.deleted || !msg.body) return { ok: false, error: 'NOT_CARD' };
    if (msg.seq === null) return { ok: false, error: 'NOT_SENT' };
    const t = targetOf(msg);
    if (!t) return { ok: false, error: 'NOT_CARD' };
    hook();
    try {
      await reconcile(chatId);
      const s0 = await store.load(chatId);
      const base = withOwn(settle(s0, t, t.id), t, me());
      if (s0.own.length >= MAX_OWN) return { ok: false, error: 'BUSY' };
      // at > everything this user has sent or had accepted (also from another device with a faster clock), so receivers never drop it
      const at = Math.max(Date.now(), highestOwnAt(s0, me()) + 1);
      const r = build(t, base, at);
      if (!r) return { ok: true };
      if ('error' in r) return { ok: false, error: r.error };
      const raw = { ...r.body, id: t.id, from: t.author, at };
      const cmid = t.kind === 'todo' ? await engine.sendTodoOp(chatId, raw as never) : t.kind === 'article' ? await engine.sendArticleOp(chatId, raw as never) : await engine.sendVote(chatId, raw as never);
      const body = { ...raw, v: 1, t: OP_KIND[t.kind], h: 1 } as unknown as EventBody;
      try {
        await store.update(chatId, (cur) => ({ ...cur, sentAt: Math.max(cur.sentAt, at), own: [...cur.own, { cmid, id: t.id, body }].slice(-MAX_OWN) }));
        await reconcile(chatId); // the ack / a refusal may already have happened
      } catch {
        /* the event IS queued (storage full / private mode): report ok, a retry would duplicate; the stored row reaches us via `stored` / catchUp */
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errOf(e) };
    }
  });
}

/** Whether `sender` (me) may send this event for the target: the same acceptance the receivers apply. */
const allowed = (b: EventBody, t: Target, card?: Card): boolean =>
  b.t === 'todo_op' && t.kind === 'todo' ? !!acceptTodoOp(b, me(), 1, t, card) : b.t === 'vote' && t.kind === 'poll' ? !!acceptVote(b, me(), 1, t) : b.t === 'article_op' && t.kind === 'article' ? !!acceptArticleOp(b, me(), 1, t) : false;
const OP_KIND = { todo: 'todo_op', poll: 'vote', article: 'article_op' } as const;
const probe = (t: Target, body: Record<string, unknown>): EventBody => ({ ...body, v: 1, t: OP_KIND[t.kind], id: t.id, from: t.author, at: 0, h: 1 }) as unknown as EventBody;

/** Tick / untick one item. NOT_ALLOWED when the list is not shared and I am not the author; ok:true without sending when it already is so. */
export function check(chatId: string, msg: MessageView, item: string, on: boolean): Promise<CardResult> {
  return act(chatId, msg, 'todo', (t, st) => {
    if (t.kind !== 'todo') return null;
    if (!allowed(probe(t, { op: 'check', item, on }), t)) return { error: 'NOT_ALLOWED' };
    const cur = deriveTodo(st.cards.get(t.id), t.body).items.find((i) => i.id === item);
    if (!cur) return { error: 'BAD_ARGUMENT' };
    return cur.checked === on ? null : { body: { op: 'check', item, on } };
  });
}

/** Adds rows at the end (trimmed, empty ones dropped, at most 10 per call). LIMIT: the list would pass 100 items. */
export function addItems(chatId: string, msg: MessageView, texts: readonly string[]): Promise<CardResult> {
  return act(chatId, msg, 'todo', (t, st) => {
    if (t.kind !== 'todo') return null;
    const clean = texts.map((x) => x.trim()).filter(Boolean);
    if (!clean.length) return null;
    if (clean.length > MAX_TODO_ADD || clean.some((x) => x.length > MAX_TODO_TEXT)) return { error: 'BAD_ARGUMENT' };
    const addProbe = probe(t, { op: 'add', items: [{ id: 'x', text: 'x' }] });
    if (!allowed(addProbe, t)) return { error: 'NOT_ALLOWED' };
    if (!allowed(addProbe, t, st.cards.get(t.id))) return { error: 'LIMIT' }; // my structure log on this card is full: a receiver would refuse it
    const have = new Set(deriveTodo(st.cards.get(t.id), t.body).items.map((i) => i.id));
    if (have.size + clean.length > MAX_TODO_ITEMS_TOTAL) return { error: 'LIMIT' };
    const items: TodoItem[] = [];
    for (const text of clean) {
      let id = newItemId();
      while (have.has(id)) id = newItemId();
      have.add(id);
      items.push({ id, text });
    }
    return { body: { op: 'add', items } };
  });
}

/** The author rewrites title and rows (`id` of an existing row keeps its tick; no `id` = a new row). 1..100 rows. */
export function setTodo(chatId: string, msg: MessageView, next: { title: string; items: readonly { id?: string; text: string }[] }): Promise<CardResult> {
  return act(chatId, msg, 'todo', (t, st) => {
    if (t.kind !== 'todo') return null;
    if (!allowed(probe(t, { op: 'set', title: '', items: [{ id: 'x', text: 'x' }] }), t)) return { error: 'NOT_ALLOWED' };
    const title = next.title.trim();
    const rows = next.items.map((i) => ({ id: i.id, text: i.text.trim() })).filter((i) => i.text);
    if (title.length > MAX_TODO_TITLE || !rows.length || rows.length > MAX_TODO_ITEMS_TOTAL || rows.some((i) => i.text.length > MAX_TODO_TEXT)) return { error: 'BAD_ARGUMENT' };
    const cur = deriveTodo(st.cards.get(t.id), t.body);
    const known = new Set(cur.items.map((i) => i.id));
    const used = new Set<string>();
    const items: TodoItem[] = [];
    for (const r of rows) {
      let id = r.id && known.has(r.id) && !used.has(r.id) ? r.id : newItemId();
      while (used.has(id) || (id !== r.id && known.has(id))) id = newItemId();
      used.add(id);
      items.push({ id, text: r.text });
    }
    if (title === cur.title && items.length === cur.items.length && items.every((i, k) => i.id === cur.items[k]!.id && i.text === cur.items[k]!.text)) return null;
    return { body: { op: 'set', title, items } };
  });
}

/** The author replaces the title and text of an article. BAD_ARGUMENT: empty / over the limits; MESSAGE_TOO_LARGE: the edit does not fit one message; NOT_ALLOWED for everybody else. ok:true when nothing changes. */
export function setArticle(chatId: string, msg: MessageView, next: { title: string; md: string }): Promise<CardResult> {
  return act(chatId, msg, 'article', (t, st) => {
    if (t.kind !== 'article') return null;
    if (!allowed(probe(t, { op: 'set', title: 'x', md: 'x' }), t)) return { error: 'NOT_ALLOWED' };
    const title = next.title.trim();
    if (!title || !next.md.trim() || title.length > MAX_ARTICLE_TITLE || next.md.length > MAX_ARTICLE_MD) return { error: 'BAD_ARGUMENT' };
    const cur = deriveArticle(st.cards.get(t.id), t.body, t.author);
    return title === cur.title && next.md === cur.md ? null : { body: { op: 'set', title, md: next.md } };
  });
}

/** Sets my vote (`ch` = option indexes; `[]` takes it back). BAD_CHOICE: out of range / duplicates / more than one in a single-choice poll. CLOSED after the close. */
export function vote(chatId: string, msg: MessageView, ch: readonly number[]): Promise<CardResult> {
  return act(chatId, msg, 'poll', (t, st) => {
    if (t.kind !== 'poll') return null;
    const card = st.cards.get(t.id);
    if (derivePoll(card, t.body).closed) return { error: 'CLOSED' };
    if (!validChoice(ch, t.body)) return { error: 'BAD_CHOICE' };
    const cur = ballotOf(card, me());
    const want = [...ch].sort((a, b) => a - b);
    if (cur.length === want.length && [...cur].sort((a, b) => a - b).every((x, i) => x === want[i])) return null;
    return { body: { ch: [...ch] } };
  });
}

/** The author closes the poll. NOT_ALLOWED for everybody else; ok:true when it is closed already. */
export function endPoll(chatId: string, msg: MessageView): Promise<CardResult> {
  return act(chatId, msg, 'poll', (t, st) => {
    if (t.kind !== 'poll') return null;
    if (!allowed(probe(t, { end: true }), t)) return { error: 'NOT_ALLOWED' };
    return derivePoll(st.cards.get(t.id), t.body).closed ? null : { body: { end: true } };
  });
}

/** Re-queues my refused events of a chat. Never throws. */
export async function retry(chatId: string): Promise<void> {
  const s = await store.load(chatId);
  for (const o of s.own) {
    if (!store.isFailed(o.cmid)) continue;
    try {
      await engine.retrySend(o.cmid);
      store.setFailed(o.cmid, false);
    } catch {
      /* stays failed */
    }
  }
}
