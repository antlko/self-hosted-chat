/**
 * Reply state and quote resolution (docs/PROTOCOL.md 5b, docs/UX.md). The pending reply of each chat lives here, ABOVE the Composer
 * (which is re-created per chat), in memory only: a reload forgets it, chat switches keep it.
 */
import { signal } from '@preact/signals';
import { onLock } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import { FORWARDABLE, QUOTABLE as ENGINE_QUOTABLE, type MessageView, type ReplyRef } from '../../engine';
import { MAX_BODY_BYTES, MAX_FWD_NAME, encodeBody } from '../../engine/body';
import { t } from '../../i18n';
import { ms } from './strings';

/** First line of a text, collapsed and cut for one-line quotes. Text nodes only: never HTML. */
export function oneLine(s: string, max = 100): string {
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  const c = line.replace(/\s+/g, ' ').trim();
  const cps = Array.from(c); // by code point: never a lone surrogate before the ellipsis
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : c;
}

/** " 0:42" (with a leading space) for a round video, '' when the duration is unknown. */
const vnoteDuration = (m: MessageView): string => {
  const d = Math.round((m.body as { duration?: number } | null)?.duration ?? 0);
  return d > 0 ? ` ${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}` : '';
};

/** Localized one-line description of a message for quotes and the reply bar. */
export function snippetOf(m: MessageView): string {
  const b = m.body as { text?: string; caption?: string; name?: string } | null;
  switch (m.kind) {
    case 'text':
      return oneLine(b?.text ?? '');
    case 'photo':
      return b?.caption ? `\u{1F4F7} ${oneLine(b.caption)}` : `\u{1F4F7} ${t('msg.photo')}`;
    case 'file':
      return `\u{1F4C4} ${oneLine(b?.name ?? ms('file'))}`;
    case 'voice':
      return `\u{1F3A4} ${t('msg.voice')}`;
    case 'todo':
      return `\u2611 ${oneLine((m.body as { title?: string } | null)?.title || t('msg.todo'))}`;
    case 'poll':
      return `\u{1F4CA} ${oneLine((m.body as { q?: string } | null)?.q ?? t('msg.poll'))}`;
    case 'article':
      return `\u{1F4C4} ${oneLine((m.body as { title?: string } | null)?.title ?? t('msg.article'))}`;
    case 'vnote':
      return `\u{1F3A5} ${t('msg.vnote')}${vnoteDuration(m)}`;
    default:
      return '';
  }
}

/** Display name of a chat member for quotes (own messages: "You"). */
export function nameInChat(chatId: string, userId: string): string {
  const chat = engine.getChat(chatId);
  const m = chat?.members.find((x) => x.userId === userId);
  if (m?.self) return ms('you');
  return m?.name || t('common.unknown');
}

/** What a reply may quote: the engine's set (text, photo, file, voice, checklist, poll, article, round video). */
export const QUOTABLE: ReadonlySet<string> = ENGINE_QUOTABLE;

/** Largest attachment that is forwarded by downloading, decrypting and re-encrypting it in this tab (the same download path as viewing it). */
export const FORWARD_MAX_BYTES = 64 * 1024 * 1024;

/** Text, photo, file and voice messages that were decrypted and are not deleted. Calls, system rows, undecryptable rows and huge attachments: no. */
export function forwardable(m: MessageView): boolean {
  if (m.state !== 'ok' || m.deleted || m.seq === null || !m.body) return false;
  const b = m.body as { size?: number; more?: { size: number }[] };
  switch (m.kind) {
    case 'text':
      return true;
    case 'photo':
    case 'file':
    case 'voice':
    case 'vnote':
      return (b.size ?? 0) + (b.more ?? []).reduce((n, x) => n + x.size, 0) <= FORWARD_MAX_BYTES;
    case 'todo':
    case 'article':
      return FORWARDABLE.has(m.kind); // a poll is not forwardable
    default:
      return false;
  }
}

/**
 * Whether the forwarded copy (the same content plus the `fwd` header, worst-case name length) stays under the body cap. A text close to the cap or a
 * big album does not: the sender would refuse it with MESSAGE_TOO_LARGE, so the UI says so up front. Media bodies are rebuilt (new key, ids): the
 * original size plus a margin stands in for them.
 */
export function forwardFits(m: MessageView): boolean {
  const b = m.body as ({ t?: string; reply?: unknown; fwd?: unknown } & Record<string, unknown>) | null;
  if (!b) return false;
  const rest: Record<string, unknown> = { ...b };
  delete rest.reply;
  delete rest.fwd;
  const fwd = { name: '\u{1F600}'.repeat(MAX_FWD_NAME) }; // 4 bytes per character: the largest header
  try {
    return encodeBody({ ...rest, fwd } as never).length + (m.kind === 'text' ? 0 : 64) <= MAX_BODY_BYTES;
  } catch {
    return false;
  }
}

/** Replies are possible in active chats only (a closed chat has no composer). */
export const canReplyIn = (chatId: string): boolean => engine.getChat(chatId)?.state === 'active';

export interface ReplyTarget {
  chatId: string;
  /** What goes on the wire. */
  ref: ReplyRef;
  /** Local-only, for the reply bar. */
  name: string;
  snippet: string;
}

export const replies = signal<Record<string, ReplyTarget>>({});

export function startReply(msg: MessageView): void {
  if (msg.seq === null || !QUOTABLE.has(msg.kind)) return;
  wire(); // listens for the original being deleted for everyone
  replies.value = {
    ...replies.peek(),
    [msg.chatId]: { chatId: msg.chatId, ref: { id: msg.clientMsgId, from: msg.senderUserId, seq: msg.seq }, name: nameInChat(msg.chatId, msg.senderUserId), snippet: snippetOf(msg) },
  };
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());
}
export function clearReply(chatId: string): void {
  if (!(chatId in replies.peek())) return;
  const rest = { ...replies.peek() };
  delete rest[chatId];
  replies.value = rest;
}
/**
 * Media sends (photo, file, voice): takes the pending reply of the chat for the message about to be queued and clears the bar, exactly as a
 * text send does. `restore` puts it back when queuing failed (only if the user has not picked another reply meanwhile).
 */
export function takeReply(chatId: string): { extras: { reply?: ReplyRef }; restore: () => void } {
  const r = replies.peek()[chatId];
  if (!r) return { extras: {}, restore: () => undefined };
  clearReply(chatId);
  return {
    extras: { reply: r.ref },
    restore: () => {
      if (!(chatId in replies.peek())) replies.value = { ...replies.peek(), [chatId]: r };
    },
  };
}
export const replyOf = (chatId: string): ReplyTarget | undefined => replies.value[chatId];

// ---- resolving a quote at render time (resolve-only: nothing but the reference travels) ----

export type Quoted = { state: 'ok'; msg: MessageView } | { state: 'deleted' } | { state: 'unavailable' };

/** The same-chat, same-sender rule (like "delete for everyone"): a quote only shows what the stored message with that id really is, sent by the claimed user. */
export function judge(ref: ReplyRef, found: MessageView | null): Quoted {
  if (!found || found.senderUserId !== ref.from) return { state: 'unavailable' };
  if (found.deleted) return { state: 'deleted' };
  if (found.state !== 'ok' || !QUOTABLE.has(found.kind)) return { state: 'unavailable' };
  return { state: 'ok', msg: found };
}

/** What the local store holds for (chat, id): the stored message or null. The sender check is NOT part of it: it is made against each reference on every read. */
const cache = new Map<string, MessageView | null>();
/** Bumped when a cached answer may have changed (deletes, a missing original arriving); quote components re-resolve. */
export const quoteTick = signal(0);
/** Bumped with every invalidation: a lookup that started before a bump is not written to the cache. */
let version = 0;
const ck = (chatId: string, id: string): string => `${chatId}\u0000${id}`;
let wired: object | null = null;
let unsub: (() => void) | null = null;

function invalidate(): void {
  version++;
  quoteTick.value++;
}

function wire(): void {
  if (wired === engine) return;
  const changed = wired !== null;
  wired = engine;
  unsub?.();
  unsub = null;
  if (changed) {
    cache.clear();
    invalidate();
  }
  if (typeof engine.subscribe !== 'function') return;
  const off = engine.subscribe((type, p) => {
    if (type === 'deleted') {
      const d = p as { chatId: string; clientMsgIds: string[] };
      for (const id of d.clientMsgIds) cache.delete(ck(d.chatId, id));
      // the reply bar must not keep quoting a message that is gone for everyone
      const pending = replies.peek()[d.chatId];
      if (pending && d.clientMsgIds.includes(pending.ref.id)) clearReply(d.chatId);
      invalidate();
    } else if (type === 'messages') {
      const d = p as { chatId: string; change?: string };
      let dropped = false;
      for (const [k, v] of cache) {
        if (v === null && k.startsWith(`${d.chatId}\u0000`)) {
          cache.delete(k);
          dropped = true;
        }
      }
      if (dropped) invalidate();
      else version++;
    }
  });
  unsub = typeof off === 'function' ? off : null;
}

export function resolveQuote(chatId: string, ref: ReplyRef): Promise<Quoted> {
  wire();
  const key = ck(chatId, ref.id);
  if (cache.has(key)) return Promise.resolve(judge(ref, cache.get(key) ?? null));
  const v = version;
  return engine
    .findMessage(chatId, ref.id)
    .catch(() => null)
    .then((found) => {
      if (v === version) {
        cache.set(key, found);
        if (cache.size > 500) cache.delete(cache.keys().next().value as string);
      }
      return judge(ref, found);
    });
}
/** The cached answer for exactly this reference (judged now), or undefined when nothing is cached. */
export const cachedQuote = (chatId: string, ref: ReplyRef): Quoted | undefined => {
  const key = ck(chatId, ref.id);
  return cache.has(key) ? judge(ref, cache.get(key) ?? null) : undefined;
};
/** App lock: pending reply bars (names, snippets) and resolved quotes are decrypted content. */
export function clearReplyState(): void {
  replies.value = {};
  cache.clear();
  invalidate();
}
onLock(clearReplyState);
export function resetQuotes(): void {
  cache.clear();
  version++;
  unsub?.();
  unsub = null;
  wired = null;
}

// ---- jump to the original (implemented by the MessageList of the chat) ----
const jumpers = new Map<string, (clientMsgId: string) => Promise<boolean>>();
export const registerJumper = (chatId: string, fn: (clientMsgId: string) => Promise<boolean>): (() => void) => {
  jumpers.set(chatId, fn);
  return () => {
    if (jumpers.get(chatId) === fn) jumpers.delete(chatId);
  };
};
export const jumpToMessage = (chatId: string, clientMsgId: string): Promise<boolean> => jumpers.get(chatId)?.(clientMsgId) ?? Promise.resolve(false);
