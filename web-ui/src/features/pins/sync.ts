/**
 * Shared pinned messages, feature-state layer (ADR-013; wire: docs/PROTOCOL.md 5g). Lazy: loaded with the pin bar / menu, and by the single
 * `stored` filter in index.ts. Public API for the UI (PinBar, service line, message menu):
 *
 *   load(chatId): Promise<PinList>                     resolved pins {items (most recently pinned first), ids, failed}
 *   subscribe(chatId, cb: (l: PinList) => void): () => void   cb runs at once and whenever the list of that chat changes
 *   pin(chatId, target, on): Promise<PinResult>        pin / unpin; sends ONE sealed `pin` body; ok:true no-op when nothing changes
 *   retry(chatId): Promise<void>                       re-queues my refused pins (PinList.failed)
 *   target(chatId, body): Promise<{seq, view}|null>    service line: where a `pin` row points + the stored target (null: not resolvable here -> not tappable, "a message")
 *   senderLabel(chatId, userId): string | null         null = me ("You pinned ..."), else the member's name ('' unknown -> t('common.unknown'))
 *   catchUp(chatId): Promise<void>                     chat open: scans stored history back to the last scan (<= CATCHUP_CAP rows)
 *   MAX_PINS                                           UI limit (20); pin() answers {ok:false, error:'LIMIT'}
 *
 * Feeds (no UI involvement): `applyBatch` (index.ts, engine `stored` event) and `catchUp`. Ordering = model.fold.
 */
import { effect } from '@preact/signals';
import { lockGeneration } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import { EngineError, PINNABLE, type MessageBody, type MessageView } from '../../engine';
import { decodeBody, encodeBody } from '../../engine/body';
import { pins as store } from './instance';
import { MAX_PENDING, MAX_PINS, asPin, byPinRecency, effectiveOn, effectivePins, foldAll, isId, isUser, toBody, type Pending, type PinRow, type State } from './model';
import { pinsVersion } from './store';

export { MAX_PINS };

export type PinResult = { ok: true } | { ok: false; error: string };

/** The part of MessageRecord / MessageView this layer reads. */
export interface FeedRow {
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  kind: string;
  state: string;
  body: MessageBody | unknown;
}

export interface PinItem {
  /** target clientMsgId */
  id: string;
  /** stored seq of the target (never the hint of the row) */
  seq: number;
  /** who pinned it (userId; my own queued pin: my userId) */
  by: string;
  /** the target message, ready to render a bar line from */
  view: MessageView;
  /** my pin is queued, not confirmed yet */
  pending: boolean;
}
export interface PinList {
  /** Resolved pins: target stored, not deleted, pinnable, author == the row's `from`. Most recently pinned first (`byPinRecency`). */
  items: readonly PinItem[];
  /** Every target that is effectively pinned, resolved or not (Pin / Unpin menu item: `ids.has(clientMsgId)`). */
  ids: ReadonlySet<string>;
  /** One of my pins was refused by the outbox ("Not sent, tap to retry" -> retry()). */
  failed: boolean;
}
export const NO_PINS: PinList = { items: [], ids: new Set(), failed: false };

export const CATCHUP_CAP = 2000;
const PAGE = 250;

export function senderLabel(chatId: string, userId: string): string | null {
  const m = engine.getChat(chatId)?.members.find((x) => x.userId === userId);
  if (m?.self || userId === engine.me.userId) return null;
  return m?.name ?? '';
}

/** Chat -> ids this layer cares about (targets and my pending cmids), so the event feed can skip everything else. */
const watch = new Map<string, Set<string>>();

/** A target counts only when it resolves here: stored, not deleted, pinnable, and its real author is the one the pin row names. */
const resolves = (v: MessageView | null, from: string): v is MessageView => !!v && !v.deleted && v.seq !== null && PINNABLE.has(v.kind) && v.senderUserId === from;

export async function load(chatId: string): Promise<PinList> {
  hook();
  const lock = lockGeneration();
  const s = await store.load(chatId);
  const eff = effectivePins(s);
  const w = new Set<string>(s.pending.map((p) => p.cmid));
  for (const e of eff) w.add(e.id);
  watch.set(chatId, w);
  const items: PinItem[] = [];
  for (const e of [...eff].sort(byPinRecency)) {
    const v = await engine.findMessage(chatId, e.id).catch(() => null);
    if (resolves(v, e.from)) items.push({ id: e.id, seq: v.seq as number, by: e.by || engine.me.userId, view: v, pending: e.pending });
  }
  if (lock !== lockGeneration()) return NO_PINS;
  return { items, ids: new Set(eff.map((e) => e.id)), failed: s.pending.some((p) => store.isFailed(p.cmid)) };
}

const key = (l: PinList): string => JSON.stringify([l.items.map((i) => [i.id, i.seq, i.by, i.pending, i.view.body && (i.view.body as { text?: string }).text]), l.failed, [...l.ids]]);
export function subscribe(chatId: string, cb: (l: PinList) => void): () => void {
  let live = true;
  let prev = '';
  let token = 0;
  const off = effect(() => {
    void pinsVersion.value;
    const mine = ++token; // only the latest load result is delivered
    void load(chatId).then((l) => {
      if (!live || mine !== token || key(l) === prev) return;
      prev = key(l);
      cb(l);
    });
  });
  return () => {
    live = false;
    off();
  };
}

/** Service line: where a `pin` row points. null: the target is not here (or contradicts `from`), so the line is not tappable. */
export async function target(chatId: string, body: unknown): Promise<{ seq: number; view: MessageView } | null> {
  const b = asPin(body);
  if (!b) return null;
  const v = await engine.findMessage(chatId, b.id).catch(() => null);
  return resolves(v, b.from) ? { seq: v.seq as number, view: v } : null;
}

// ---- feeds ----------------------------------------------------------------------------------------------------------

const pinRows = (rows: readonly FeedRow[]): FeedRow[] => rows.filter((m) => m.kind === 'pin' && m.state === 'ok' && m.seq !== null && m.body);

/**
 * Folds rows (ascending) into the chat's state; clears my pending pins whose own row is among them. `upTo`: a catch-up scan covered the chat
 * up to that seq. A row whose STORED target has another author than `from` (or is not pinnable) is ignored here, where the message store is
 * reachable; a target that is not stored yet is accepted (it resolves, or not, when read). Rows of other kinds are ignored.
 */
async function apply(chatId: string, rows: readonly FeedRow[], upTo = 0): Promise<void> {
  const ps = pinRows(rows);
  if (!ps.length && !upTo) return;
  const ok: FeedRow[] = [];
  const cache = new Map<string, MessageView | null>();
  for (const m of ps) {
    const b = asPin(m.body);
    if (!b || !isUser(m.senderUserId)) continue;
    if (!cache.has(b.id)) cache.set(b.id, await engine.findMessage(chatId, b.id).catch(() => null));
    const v = cache.get(b.id);
    if (v && !v.deleted && v.seq !== null && (v.senderUserId !== b.from || !PINNABLE.has(v.kind))) continue;
    ok.push(m);
  }
  const mineAts = ok.filter((m) => m.senderUserId === engine.me.userId).map((m) => (asPin(m.body) as { at: number }).at);
  const confirmed = new Set(ps.map((m) => m.clientMsgId));
  await store.update(chatId, (s) => {
    const r = foldAll(
      s,
      ok.map((m): PinRow => ({ seq: m.seq as number, sender: m.senderUserId, body: m.body })),
    );
    const pending = s.pending.filter((p) => !confirmed.has(p.cmid));
    const newUpTo = Math.max(s.upTo, upTo);
    const sentAt = Math.max(s.sentAt, ...mineAts);
    if (!r.applied && pending.length === s.pending.length && newUpTo === s.upTo && sentAt === s.sentAt) return null;
    return { ...r.state, upTo: newUpTo, sentAt, pending };
  });
}

/** Engine `stored` batch (own + incoming, ascending). Rows of other kinds are ignored, so a whole batch can be passed in. */
export async function applyBatch(chatId: string, rows: readonly FeedRow[]): Promise<void> {
  hook();
  await apply(chatId, rows);
}

const scans = new Map<string, Promise<void>>();
/**
 * Chat open: walks the stored history newest -> oldest back to the previous scan (cap CATCHUP_CAP rows), folds the pin rows ascending and
 * records the new `upTo`. Re-running is harmless (the reducer is idempotent). Safety net only: the live path is the `stored` feed.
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
  const { upTo } = await store.load(chatId);
  const found: FeedRow[] = [];
  let page = await engine.loadLatest(chatId, PAGE);
  let newest = 0;
  let scanned = 0;
  for (;;) {
    const stored = page.messages.filter((m) => m.seq !== null);
    if (!stored.length) break;
    newest = Math.max(newest, stored[stored.length - 1]!.seq!);
    scanned += stored.length;
    found.push(...stored.filter((m) => m.kind === 'pin'));
    const oldest = stored[0]!.seq!;
    // cap reached: rows below the window are skipped for good (upTo is still set to the newest seq; ADR-013 cap)
    if (!page.hasMore || oldest <= upTo || scanned >= CATCHUP_CAP) break;
    page = await engine.loadBefore(chatId, oldest, PAGE);
  }
  if (lock !== lockGeneration()) return; // locked while scanning: nothing decrypted is kept
  found.sort((a, b) => a.seq! - b.seq!);
  await apply(chatId, found, newest);
}

// ---- my pins (pending) ----------------------------------------------------------------------------------------------

let hooked: object | null = null;
/** Once per engine: outbox changes of my pending pins, and changes of a pinned target (arrived / deleted), refresh the list. */
function hook(): void {
  if (hooked === engine) return;
  hooked = engine;
  engine.subscribe((type, p) => {
    if (type !== 'messages' && type !== 'deleted') return;
    const e = p as { chatId: string; clientMsgIds: string[] };
    const w = watch.get(e.chatId);
    if (!w || !e.clientMsgIds.some((id) => w.has(id))) return;
    if (type === 'messages' && store.pendingCmids(e.chatId)?.size) void reconcile(e.chatId).catch(() => undefined);
    pinsVersion.value++;
  });
}

/** Re-derives the state of my pending pins from the engine: stored -> folded and cleared, gone (discarded) -> dropped, 'failed' -> retry offered. */
export async function reconcile(chatId: string): Promise<void> {
  const s = await store.load(chatId);
  if (!s.pending.length) return;
  const stored: FeedRow[] = [];
  const gone = new Set<string>();
  for (const p of s.pending) {
    const v = await engine.findMessage(chatId, p.cmid).catch(() => undefined);
    if (v === undefined) continue; // lookup failed: decide next time
    if (v && v.seq === null) store.setFailed(p.cmid, v.status === 'failed');
    else if (v) stored.push(v);
    else gone.add(p.cmid);
  }
  if (stored.length) await apply(chatId, stored);
  if (gone.size) await store.update(chatId, (cur) => (cur.pending.some((p) => gone.has(p.cmid)) ? { ...cur, pending: cur.pending.filter((p) => !gone.has(p.cmid)) } : null));
}

const chains = new Map<string, Promise<unknown>>();
const one = <T>(chatId: string, f: () => Promise<T>): Promise<T> => {
  const next = (chains.get(chatId) ?? Promise.resolve()).then(f, f);
  chains.set(chatId, next.catch(() => undefined));
  return next;
};
const errOf = (e: unknown): string => (e instanceof EngineError ? e.code : 'SEND_FAILED');

/** The part of a message the menu has at hand. */
export interface PinTarget {
  clientMsgId: string;
  seq: number | null;
  senderUserId: string;
  kind: string;
  deleted?: boolean;
}

/**
 * Pin (`on` true) or unpin. Queues ONE sealed `pin` body through the outbox; nothing is sent when the effective state already equals `on`
 * (my queued pin counts). Errors: 'NO_CHAT', 'BAD_TARGET', 'NOT_PINNABLE' (kind / deleted), 'NOT_SENT' (target not stored yet), 'LIMIT' (20
 * pins in the chat: the UI says "Unpin a message first", nothing is auto-unpinned), or an EngineError code (PASSIVE_TAB, CHAT_CLOSED,
 * KEY_CHANGE_BLOCKED...), in which case nothing changed.
 */
export function pin(chatId: string, t: PinTarget, on: boolean): Promise<PinResult> {
  return one(chatId, async () => {
    if (!engine.getChat(chatId)) return { ok: false, error: 'NO_CHAT' };
    if (!isId(t.clientMsgId) || !isUser(t.senderUserId)) return { ok: false, error: 'BAD_TARGET' };
    if (t.deleted || !PINNABLE.has(t.kind as never)) return { ok: false, error: 'NOT_PINNABLE' };
    if (t.seq === null || !Number.isSafeInteger(t.seq) || t.seq < 1 || t.seq > 2147483647) return { ok: false, error: 'NOT_SENT' };
    hook();
    try {
      await reconcile(chatId);
      let s: State = await store.load(chatId);
      const failedSame = s.pending.filter((p) => p.id === t.clientMsgId && store.isFailed(p.cmid));
      if (failedSame.some((p) => p.on === on)) {
        await engine.retrySend(failedSame.find((p) => p.on === on)!.cmid);
        store.setFailed(failedSame.find((p) => p.on === on)!.cmid, false);
        return { ok: true };
      }
      // a refused pin of the opposite kind is replaced by this request
      for (const p of failedSame) await engine.discardFailed(p.cmid).catch(() => undefined);
      if (failedSame.length) {
        s = await store.update(chatId, (cur) => ({ ...cur, pending: cur.pending.filter((p) => !failedSame.some((f) => f.cmid === p.cmid)) }));
      }
      if (effectiveOn(s, t.clientMsgId) === on) return { ok: true };
      if (on && (await load(chatId)).items.length >= MAX_PINS) return { ok: false, error: 'LIMIT' };
      // at > everything this user has sent or had accepted (also from another device with a faster clock), so receivers never drop it
      let last = s.sentAt;
      for (const e of s.entries.values()) last = Math.max(last, e.lastAt.get(engine.me.userId) ?? 0);
      for (const p of s.pending) last = Math.max(last, p.at);
      const body = toBody({ id: t.clientMsgId, from: t.senderUserId, seq: t.seq }, on, last);
      const back = decodeBody(encodeBody(body)); // the receiver's strict rules: never queue what the peer would refuse
      if (!back || back.t !== 'pin') return { ok: false, error: 'BAD_TARGET' };
      const cmid = await engine.enqueueBody(chatId, body);
      try {
        const add: Pending = { cmid, id: body.id, from: body.from, seq: body.seq, on, at: body.at };
        await store.update(chatId, (cur) => ({ ...cur, sentAt: Math.max(cur.sentAt, body.at), pending: [...cur.pending, add].slice(-MAX_PENDING) }));
        await reconcile(chatId); // the ack / a refusal may already have happened
      } catch {
        /* the message IS queued (storage full / private mode): report ok, a retry would duplicate; the stored row reaches us via `stored` / catchUp */
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errOf(e) };
    }
  });
}

/** Re-queues my refused pins of a chat (`PinList.failed`). Never throws. */
export async function retry(chatId: string): Promise<void> {
  const s = await store.load(chatId);
  for (const p of s.pending) {
    if (!store.isFailed(p.cmid)) continue;
    try {
      await engine.retrySend(p.cmid);
      store.setFailed(p.cmid, false);
    } catch {
      /* stays failed */
    }
  }
}
