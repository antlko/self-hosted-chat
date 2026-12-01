import { checkKey, keyOf } from './keys';
import type { ChatRecord, ContactRecord, DraftRecord, LocalStore, MemberRecord, MessageQuery, MessageRecord, OutboxRecord, PendingRef, SecretRecord, StoreKey, StoreOp, TableName } from './types';

export const IDB_VERSION = 1;

const SCHEMA: Record<TableName, string | string[]> = {
  meta: 'key',
  settings: 'key',
  secrets: 'key',
  chats: 'chatId',
  drafts: 'chatId',
  members: ['chatId', 'userId'],
  contacts: 'userId',
  messages: ['chatId', 'seq'],
  pending: ['chatId', 'seq'],
  outbox: 'clientMsgId',
};

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });

/**
 * IndexedDB LocalStore. `factory` is injectable (fake-indexeddb in tests).
 * Non-extractable CryptoKeys are stored as structured clones, as browsers allow.
 */
export async function openIdbStore(name: string, factory: IDBFactory = globalThis.indexedDB, keyRange: typeof IDBKeyRange = globalThis.IDBKeyRange): Promise<LocalStore> {
  if (!factory) throw new Error('IndexedDB unavailable');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = factory.open(name, IDB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const [t, kp] of Object.entries(SCHEMA)) {
        const s = d.createObjectStore(t, { keyPath: kp });
        if (t === 'messages') s.createIndex('byClient', ['chatId', 'clientMsgId']);
        if (t === 'outbox') s.createIndex('byOrdinal', 'ordinal');
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb open failed'));
    r.onblocked = () => reject(new Error('idb open blocked'));
  });
  db.onversionchange = () => db.close(); // a wipe (deleteDatabase) from this or another tab must not be blocked by us
  return new IdbStore(db, keyRange);
}

class IdbStore implements LocalStore {
  constructor(
    private readonly db: IDBDatabase,
    private readonly KR: typeof IDBKeyRange,
  ) {}

  private s(table: TableName, mode: IDBTransactionMode = 'readonly'): IDBObjectStore {
    return this.db.transaction(table, mode).objectStore(table);
  }
  private async getOne<V>(table: TableName, key: StoreKey): Promise<V | undefined> {
    return (await wrap(this.s(table).get(key.length === 1 ? (key[0] as IDBValidKey) : (key as IDBValidKey)))) as V | undefined;
  }
  private async all<V>(table: TableName, range?: IDBKeyRange): Promise<V[]> {
    return (await wrap(this.s(table).getAll(range))) as V[];
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.getOne<{ value: T }>('meta', [key]))?.value;
  }
  async getSetting<T>(key: string): Promise<T | undefined> {
    return (await this.getOne<{ value: T }>('settings', [key]))?.value;
  }
  listChats(): Promise<ChatRecord[]> {
    return this.all('chats');
  }
  listMembers(chatId: string): Promise<MemberRecord[]> {
    return this.all('members', this.KR.bound([chatId], [chatId, '￿']));
  }
  async listAllMembers(): Promise<Map<string, MemberRecord[]>> {
    const out = new Map<string, MemberRecord[]>();
    for (const m of await this.all<MemberRecord>('members')) (out.get(m.chatId) ?? out.set(m.chatId, []).get(m.chatId)!).push(m);
    return out;
  }
  listContacts(): Promise<ContactRecord[]> {
    return this.all('contacts');
  }
  getMessage(chatId: string, seq: number): Promise<MessageRecord | undefined> {
    return this.getOne('messages', [chatId, seq]);
  }
  async hasMessage(chatId: string, seq: number): Promise<boolean> {
    return (await wrap(this.s('messages').count([chatId, seq]))) > 0;
  }
  existingSeqs(chatId: string, seqs: number[]): Promise<Set<number>> {
    const out = new Set<number>();
    if (!seqs.length) return Promise.resolve(out);
    return new Promise((resolve, reject) => {
      const st = this.s('messages');
      let pending = seqs.length;
      for (const seq of seqs) {
        const r = st.count([chatId, seq]);
        r.onsuccess = () => {
          if (r.result > 0) out.add(seq);
          if (--pending === 0) resolve(out);
        };
        r.onerror = () => reject(r.error ?? new Error('idb count failed'));
      }
    });
  }
  async findMessageByClientId(chatId: string, clientMsgId: string): Promise<MessageRecord | undefined> {
    return (await wrap(this.s('messages').index('byClient').get([chatId, clientMsgId]))) as MessageRecord | undefined;
  }
  queryMessages(chatId: string, q: MessageQuery): Promise<MessageRecord[]> {
    if (q.limit <= 0) return Promise.resolve([]);
    const lo = q.afterSeq ?? -Infinity;
    const hi = q.beforeSeq ?? Infinity;
    const range = this.KR.bound([chatId, lo], [chatId, hi], q.afterSeq !== undefined, q.beforeSeq !== undefined);
    const out: MessageRecord[] = [];
    return new Promise<MessageRecord[]>((resolve, reject) => {
      const r = this.s('messages').openCursor(range, q.order === 'asc' ? 'next' : 'prev');
      r.onsuccess = () => {
        const c = r.result;
        if (!c || out.length >= q.limit) return resolve(out);
        out.push(c.value as MessageRecord);
        if (out.length >= q.limit) return resolve(out);
        c.continue();
      };
      r.onerror = () => reject(r.error ?? new Error('idb cursor failed'));
    });
  }
  listPending(chatId: string): Promise<PendingRef[]> {
    return this.all('pending', this.KR.bound([chatId, -Infinity], [chatId, Infinity]));
  }
  async listOutbox(): Promise<OutboxRecord[]> {
    return (await wrap(this.s('outbox').index('byOrdinal').getAll())) as OutboxRecord[];
  }
  getSecret(key: string): Promise<SecretRecord | undefined> {
    return this.getOne('secrets', [key]);
  }
  async listSecretKeys(prefix: string): Promise<string[]> {
    return (await wrap(this.s('secrets').getAllKeys(this.KR.bound(prefix, prefix + '￿')))) as string[];
  }
  getDraft(chatId: string): Promise<DraftRecord | undefined> {
    return this.getOne('drafts', [chatId]);
  }
  listDrafts(): Promise<DraftRecord[]> {
    return this.all('drafts');
  }

  async apply(ops: StoreOp[]): Promise<void> {
    if (ops.length === 0) return;
    for (const op of ops) {
      if (op.op === 'del') checkKey(op.table, op.key);
      else keyOf(op.table, op.value as never);
    }
    const names = [...new Set(ops.map((o) => o.table))];
    return new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('idb tx failed'));
      tx.onabort = () => reject(tx.error ?? new Error('idb tx aborted'));
      try {
        for (const op of ops) {
          const st = tx.objectStore(op.table);
          if (op.op === 'put') st.put(op.value);
          else st.delete(op.key.length === 1 ? (op.key[0] as IDBValidKey) : (op.key as IDBValidKey));
        }
      } catch (e) {
        tx.abort();
        reject(e);
      }
    });
  }

  async clear(): Promise<void> {
    const names = Object.keys(SCHEMA);
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('idb clear failed'));
      for (const n of names) tx.objectStore(n).clear();
    });
  }
  async close(): Promise<void> {
    this.db.close();
  }
}
