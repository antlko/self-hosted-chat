/** Adapter: real Engine -> SearchService dependencies. Uses only the public engine API (incl. sealForFeature/openForFeature for the index master key). */
import type { Engine, MessageView } from '../engine';
import { createWorkerClient } from './client';
import { type MsgLite, SearchService, type TextSource } from './service';
import { deleteIdbIndex, openIdbIndexStorage } from './storage';
import { textOfBody } from './text';

function lite(m: MessageView): MsgLite {
  return { seq: m.seq ?? -1, ts: m.ts, text: m.state === 'ok' ? textOfBody(m.body) : null, ok: m.state === 'ok' && m.seq !== null, outgoing: m.outgoing, senderUserId: m.senderUserId };
}

export function engineSource(engine: Engine): TextSource {
  return {
    chats: () => engine.listChats().map((c) => c.chatId),
    hidden: (chatId) => {
      const c = engine.getChat(chatId);
      return !c || c.state !== 'active';
    },
    async page(chatId, beforeSeq, n) {
      const p = beforeSeq === null ? await engine.loadLatest(chatId, n) : await engine.loadBefore(chatId, beforeSeq, n);
      return { messages: p.messages.filter((m) => m.seq !== null).map(lite), hasMore: p.hasMore };
    },
    async get(chatId, seq) {
      const p = await engine.loadBefore(chatId, seq + 1, 1);
      const m = p.messages[0];
      return m && m.seq === seq ? lite(m) : undefined;
    },
    pendingRemovals: () => engine.pendingIndexRemovals(),
    ackRemovals: (chatId, seqs) => engine.ackIndexRemovals(chatId, seqs),
    onDeleted(cb) {
      return engine.subscribe((type, payload) => {
        if (type === 'deleted') cb((payload as { chatId: string }).chatId, (payload as { seqs: number[] }).seqs);
      });
    },
    pendingChatPurges: () => engine.pendingChatPurges(),
    ackChatPurge: (chatId) => engine.ackChatPurge(chatId),
    onChatDeleted(cb) {
      return engine.subscribe((type, payload) => {
        if (type === 'chatDeleted') cb((payload as { chatId: string }).chatId);
      });
    },
    onStored(cb) {
      return engine.subscribe((type, payload) => {
        if (type !== 'stored') return;
        const b = payload as { chatId: string; messages: { seq: number; ts: number; body: unknown; outgoing: boolean; senderUserId: string }[] };
        cb(
          b.chatId,
          b.messages.map((m) => ({ seq: m.seq, ts: m.ts, text: textOfBody(m.body), ok: true, outgoing: m.outgoing, senderUserId: m.senderUserId })),
        );
      });
    },
  };
}

/** Manifest-generation high-water mark outside the index database (a restored backup of the DB shows up as a lower generation). */
function genStore(account: string): { get(): number; set(n: number): void } {
  const key = `search-gen:${account}`;
  return {
    get() {
      try {
        return Number(localStorage.getItem(key)) || 0;
      } catch {
        return 0;
      }
    },
    set(n) {
      try {
        if (n > (Number(localStorage.getItem(key)) || 0)) localStorage.setItem(key, String(n));
      } catch {
        /* private mode */
      }
    },
  };
}

export function createEngineSearch(engine: Engine, maxHeapBytes?: number): SearchService {
  return new SearchService({
    source: engineSource(engine),
    sealMaster: (plain) => engine.sealForFeature('search', 'master', plain),
    openMaster: (blob) => engine.openForFeature('search', 'master', blob),
    openMeta: () => openIdbIndexStorage(),
    createClient: () => createWorkerClient(),
    deleteDatabase: () => {
      try {
        localStorage.removeItem(`search-gen:${engine.me?.userId ?? 'account'}`);
      } catch {
        /* ignore */
      }
      return deleteIdbIndex();
    },
    lockName: `search-index:${engine.me?.userId ?? 'account'}`,
    gens: genStore(engine.me?.userId ?? 'account'),
    maxHeapBytes,
  });
}
