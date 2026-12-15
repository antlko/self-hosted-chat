/**
 * Sending helpers for the card kinds of ADR-015 (checklist, poll, article, and their hidden event rows). Like `media.ts` they validate the
 * body with the RECEIVER's own decoder before it is queued: never queue what a peer would refuse or silently drop. State and folding live in
 * `features/cards`; the engine only decodes, stores and carries the rows.
 */
import { EngineError } from './errors';
import type { Engine } from './engine';
import { decodeBody, encodeBody, MAX_BODY_BYTES, normalizeExtras, type ArticleBody, type ArticleOpBody, type Extras, type PollBody, type TodoBody, type TodoItem, type TodoOpBody, type VnoteBody, type VoteBody } from './body';

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A fresh checklist item id: 6 random characters of `[a-z0-9]` (collisions inside one list are the caller's to re-roll). */
export function newItemId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += ID_CHARS[x % ID_CHARS.length];
  return s;
}

/** The op-specific fields of an event body (the common ones are `id`, `from`, `at`; `v`, `t`, `h` are added here). */
type OpFields<T> = Omit<T, 'v' | 't' | 'h' | 'id' | 'from' | 'at'>;

function checked<B extends { t: string }>(body: B): B {
  if (encodeBody(body as never).length > MAX_BODY_BYTES) throw new EngineError('MESSAGE_TOO_LARGE');
  const back = decodeBody(encodeBody(body as never));
  if (!back || back.t !== body.t) throw new EngineError('BAD_ARGUMENT', `invalid ${body.t}`);
  return body;
}

function extrasOf(opts: { reply?: unknown; fwd?: unknown } | undefined, allowFwd: boolean): Extras {
  if (!allowFwd && opts?.fwd !== undefined) throw new EngineError('BAD_ARGUMENT', 'not forwardable');
  const x = normalizeExtras(opts);
  if (!x) throw new EngineError('BAD_ARGUMENT', 'invalid reply or forward info');
  return x;
}

export function sendTodo(engine: Engine, chatId: string, t: { title: string; items: TodoItem[]; shared: boolean }, opts?: { reply?: Extras['reply']; fwd?: Extras['fwd'] }): Promise<string> {
  try {
    return engine.enqueueBody(chatId, checked({ v: 1, t: 'todo', title: t.title, items: t.items, shared: t.shared, ...extrasOf(opts, true) } as TodoBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
export function sendPoll(engine: Engine, chatId: string, p: { q: string; opts: string[]; multi: boolean }, opts?: { reply?: Extras['reply'] }): Promise<string> {
  try {
    const x = extrasOf(opts, false);
    return engine.enqueueBody(chatId, checked({ v: 1, t: 'poll', q: p.q, opts: p.opts, multi: p.multi, ...(x.reply ? { reply: x.reply } : {}) } as PollBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
export function sendArticle(engine: Engine, chatId: string, a: { title: string; md: string }, opts?: { reply?: Extras['reply']; fwd?: Extras['fwd'] }): Promise<string> {
  try {
    return engine.enqueueBody(chatId, checked({ v: 1, t: 'article', title: a.title, md: a.md, ...extrasOf(opts, true) } as ArticleBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
/** `h: 1` is added here: event rows always travel hidden. `from` = the target's real author, `at` = the sender clock chosen by the feature. */
export function sendTodoOp(engine: Engine, chatId: string, op: { id: string; from: string; at: number } & (OpFields<Extract<TodoOpBody, { op: 'check' }>> | OpFields<Extract<TodoOpBody, { op: 'add' }>> | OpFields<Extract<TodoOpBody, { op: 'set' }>>)): Promise<string> {
  try {
    return engine.enqueueBody(chatId, checked({ ...op, v: 1, t: 'todo_op', h: 1 } as TodoOpBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
/** The author's edit of an article (`set`: the new title and text); `h: 1` is added here. The whole body must fit MAX_BODY_BYTES (MESSAGE_TOO_LARGE). */
export function sendArticleOp(engine: Engine, chatId: string, op: { id: string; from: string; at: number; op: 'set'; title: string; md: string }): Promise<string> {
  try {
    return engine.enqueueBody(chatId, checked({ ...op, v: 1, t: 'article_op', h: 1 } as ArticleOpBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
export function sendVote(engine: Engine, chatId: string, v: { id: string; from: string; at: number } & ({ ch: number[] } | { end: true })): Promise<string> {
  try {
    return engine.enqueueBody(chatId, checked({ ...v, v: 1, t: 'vote', h: 1 } as unknown as VoteBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
/**
 * Queues a round video message whose blob is already uploaded (`features/media/sender.ts`). Validated with the receiver's own decoder first, and the
 * decoded copy must keep `reply` / `fwd` and the media fields: what a peer would refuse or silently drop is rejected here (BAD_ARGUMENT).
 */
export function sendVnote(engine: Engine, chatId: string, body: VnoteBody): Promise<string> {
  try {
    if (body.t !== 'vnote') throw new EngineError('BAD_ARGUMENT', 'not a vnote');
    const x = extrasOf({ reply: body.reply, fwd: body.fwd }, true);
    const back = decodeBody(encodeBody(body as never)) as VnoteBody | null;
    if (!back || back.t !== 'vnote' || back.mediaId !== body.mediaId || back.size !== body.size || back.duration !== body.duration || back.side !== body.side || back.mime !== body.mime) {
      throw new EngineError('BAD_ARGUMENT', 'invalid vnote');
    }
    return engine.enqueueBody(chatId, checked({ ...body, ...x } as VnoteBody));
  } catch (e) {
    return Promise.reject(e);
  }
}
