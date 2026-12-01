/**
 * Archive (hide a chat on this device) and local chat erase (Engine.deleteChat). See docs/CLIENT-ENGINE.md "Archive and delete chat".
 *
 * Durable records (all in the `settings` table, so they are sealed at rest like the other private records; nothing is synced):
 *   archivedChats: string[]                       chats the user hid (active chats only; closed chats are listed under Archive by their state)
 *   deletedChats:  { chatId, at }[]               tombstones: a deleted chat id is never added again by frames from the server (pruned after 30 days)
 *   purgeIndex:    { chatId, upTo }[]             search-index documents of deleted chats that still have to be removed (durable: the index may be closed)
 */
import { EngineError } from './errors';
import { mediaIdsOf } from './body';
import { idxRmKey, intentKey, rxIntentKey } from './messages';
import { type StoreOp, del, put } from '../store/types';
import type { Ctx } from './ctx';
import type { InviteLinks } from './invitelinks';
import { Mutex } from './util';

/** The server keeps ciphertext for 30 days (docs/BACKEND.md): after that no frame for the chat can arrive, so the tombstone may go. */
export const TOMBSTONE_MS = 30 * 24 * 3600 * 1000;
const TOMBSTONE_MAX = 500;
const PAGE = 500;

interface Tombstone {
  chatId: string;
  at: number;
}
interface Purge {
  chatId: string;
  upTo: number;
}

export class ChatArchive {
  private archived = new Set<string>();
  private deleted = new Map<string, number>();
  private purge = new Map<string, number>();
  private readonly mu = new Mutex();

  constructor(
    private readonly c: Ctx,
    private readonly links: () => InviteLinks,
  ) {}

  isArchived(chatId: string): boolean {
    return this.archived.has(chatId);
  }
  isDeleted(chatId: string): boolean {
    return this.deleted.has(chatId);
  }

  // ---- loading -----------------------------------------------------------------------------------

  async load(): Promise<void> {
    const c = this.c;
    const arch = (await c.store.getSetting<string[]>('archivedChats')) ?? [];
    const del_ = (await c.store.getSetting<Tombstone[]>('deletedChats')) ?? [];
    const pur = (await c.store.getSetting<Purge[]>('purgeIndex')) ?? [];
    const now = c.now();
    this.deleted = new Map(del_.filter((d) => d && typeof d.chatId === 'string' && typeof d.at === 'number' && now - d.at < TOMBSTONE_MS).map((d) => [d.chatId, d.at] as const));
    this.purge = new Map(pur.filter((p) => p && typeof p.chatId === 'string').map((p) => [p.chatId, Number.isFinite(p.upTo) ? p.upTo : 0] as const));
    // only active chats that still exist can be archived
    this.archived = new Set(arch.filter((id) => c.chats.get(id)?.state === 'active' && !this.deleted.has(id)));
    if (this.archived.size !== arch.length || this.deleted.size !== del_.length) await c.apply([this.archivedOp(), this.deletedOp()]);
    // a deletion that was interrupted (crash, closed tab) is finished now: the chat record is removed last, so it is still here
    for (const id of [...c.chats.keys()]) if (this.deleted.has(id)) await this.eraseRecords(id).catch(() => undefined);
  }

  private archivedOp(): StoreOp {
    return put('settings', { key: 'archivedChats', value: [...this.archived] });
  }
  private deletedOp(): StoreOp {
    return put('settings', { key: 'deletedChats', value: [...this.deleted].map(([chatId, at]) => ({ chatId, at })) });
  }
  private purgeOp(): StoreOp {
    return put('settings', { key: 'purgeIndex', value: [...this.purge].map(([chatId, upTo]) => ({ chatId, upTo })) });
  }

  // ---- archive ---------------------------------------------------------------------------------------

  async archive(chatId: string): Promise<void> {
    const chat = this.c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND', 'unknown chat');
    if (chat.state !== 'active') return; // closed chats are listed under Archive anyway
    await this.setArchived(chatId, true);
  }

  async unarchive(chatId: string): Promise<void> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND', 'unknown chat');
    await this.setArchived(chatId, false);
  }

  /** A new incoming message: an archived chat returns to the main list. */
  onIncoming(chatId: string): void {
    if (this.archived.has(chatId)) void this.setArchived(chatId, false).catch(() => undefined);
  }

  private setArchived(chatId: string, on: boolean): Promise<void> {
    return this.mu.run(async () => {
      if (this.archived.has(chatId) === on) return;
      const next = new Set(this.archived);
      if (on) next.add(chatId);
      else next.delete(chatId);
      const prev = this.archived;
      this.archived = next;
      try {
        await this.c.apply([this.archivedOp()]);
      } catch (e) {
        this.archived = prev;
        throw e;
      }
      this.c.emitChats(chatId);
    });
  }

  // ---- tombstones --------------------------------------------------------------------------------------

  /** An explicit join through a fresh invite brings a deleted chat back (a group invite carries the same chat id). */
  allowRejoin(chatId: string): Promise<void> {
    return this.mu.run(async () => {
      if (!this.deleted.delete(chatId)) return;
      await this.c.apply([this.deletedOp()]);
    });
  }

  // ---- search index purge (durable) ------------------------------------------------------------------------

  pendingPurges(): { chatId: string; upTo: number }[] {
    return [...this.purge].map(([chatId, upTo]) => ({ chatId, upTo }));
  }

  ackPurge(chatId: string): Promise<void> {
    return this.mu.run(async () => {
      if (!this.purge.delete(chatId)) return;
      await this.c.apply([this.purgeOp()]);
    });
  }

  // ---- erase -----------------------------------------------------------------------------------------------

  /** Erases a CLOSED chat (or one we have just left) from this device. The caller made sure the server no longer counts us as a member. */
  async erase(chatId: string): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) return;
    if (chat.state === 'active') throw new EngineError('BAD_ARGUMENT', 'chat is still active');
    await this.mu.run(async () => {
      // 1. the durable intent first: from now on the chat can never come back from a frame, and a crash is finished by load()
      this.deleted.set(chatId, c.now());
      this.archived.delete(chatId);
      this.purge.set(chatId, Math.max(chat.serverLastSeq, chat.cursor));
      const now = c.now();
      const keep = [...this.deleted].filter(([, at]) => now - at < TOMBSTONE_MS).sort((a, b) => b[1] - a[1]).slice(0, TOMBSTONE_MAX);
      this.deleted = new Map(keep);
      await c.apply([this.deletedOp(), this.archivedOp(), this.purgeOp()]);
    });
    await this.eraseRecords(chatId);
  }

  private async eraseRecords(chatId: string): Promise<void> {
    const c = this.c;
    const mediaIds = new Set<string>();
    await c.locks.run(chatId, async () => {
      // messages (tombstones included) and their pending-decrypt rows, page by page (bounded memory, bounded transactions)
      let after: number | undefined;
      for (;;) {
        const page = await c.store.queryMessages(chatId, { afterSeq: after, limit: PAGE, order: 'asc' });
        if (!page.length) break;
        const ops: StoreOp[] = [];
        for (const m of page) {
          for (const id of mediaIdsOf(m.body)) mediaIds.add(id);
          ops.push(del('messages', chatId, m.seq));
          if (m.state === 'pending-decrypt') ops.push(del('pending', chatId, m.seq));
        }
        await c.apply(ops);
        after = page[page.length - 1]!.seq;
      }
      const ops: StoreOp[] = [];
      for (const p of await c.store.listPending(chatId)) ops.push(del('pending', chatId, p.seq));
      for (const m of await c.store.listMembers(chatId)) ops.push(del('members', chatId, m.userId));
      for (const o of [...c.outbox.values()]) if (o.chatId === chatId) ops.push(del('outbox', o.clientMsgId));
      ops.push(del('drafts', chatId), del('meta', idxRmKey(chatId)), del('meta', intentKey(chatId)), del('meta', rxIntentKey(chatId)), del('secrets', `sender:${chatId}`));
      for (const k of await c.store.listSecretKeys(`recv:${chatId}:`)) ops.push(del('secrets', k));
      ops.push(...(await c.chatsvc.inviteSecretOps(chatId)));
      await c.apply(ops);
      await this.links().forgetChat(chatId);
      await c.chatsvc.pruneEarly(chatId);
      // the chat record goes last: it is what tells load() that a deletion was interrupted
      await c.apply([del('chats', chatId)]);
      const obIds = [...c.outbox.values()].filter((o) => o.chatId === chatId).map((o) => o.clientMsgId);
      for (const id of obIds) c.outbox.delete(id);
      c.chats.delete(chatId);
      c.members.delete(chatId);
      c.drafts.delete(chatId);
      c.keys.forgetChat(chatId);
      c.msgs.forgetChat(chatId, obIds);
    });
    c.events.emit('chatDeleted', { chatId, mediaIds: [...mediaIds] });
    c.emitChats(chatId);
  }
}
