import { KEY_ARITY, checkKey, keyOf } from './keys';
import type { ChatRecord, ContactRecord, DraftRecord, LocalStore, MemberRecord, MessageQuery, MessageRecord, OutboxRecord, PendingRef, SecretRecord, StoreKey, StoreOp, TableName } from './types';

const clone = <T>(v: T): T => structuredClone(v);
const k = (key: StoreKey): string => key.join('\u0000');

interface ChatMessages {
  bySeq: Map<number, MessageRecord>;
  seqs: number[]; // ascending
}

/** In-memory LocalStore for tests and headless use. `snapshot()` / `restore()` simulate persistence across restarts and backups. */
export class MemoryStore implements LocalStore {
  private tables = new Map<TableName, Map<string, unknown>>();
  private msgs = new Map<string, ChatMessages>();
  private closed = false;

  constructor() {
    this.reset();
  }

  private reset(): void {
    this.tables = new Map();
    for (const t of Object.keys(KEY_ARITY) as TableName[]) if (t !== 'messages') this.tables.set(t, new Map());
    this.msgs = new Map();
  }

  private t<V>(name: TableName): Map<string, V> {
    return this.tables.get(name) as Map<string, V>;
  }

  /** Deep copy of the entire content (a "backup"). */
  snapshot(): MemoryStoreSnapshot {
    return { tables: clone([...this.tables]), msgs: clone([...this.msgs].map(([c, m]) => [c, [...m.bySeq.values()]] as const)) };
  }

  static fromSnapshot(s: MemoryStoreSnapshot): MemoryStore {
    const m = new MemoryStore();
    m.tables = new Map(clone(s.tables));
    for (const [chatId, recs] of clone(s.msgs)) for (const r of recs) m.putMessage(chatId, r);
    return m;
  }

  private putMessage(chatId: string, r: MessageRecord): void {
    let cm = this.msgs.get(chatId);
    if (!cm) this.msgs.set(chatId, (cm = { bySeq: new Map(), seqs: [] }));
    if (!cm.bySeq.has(r.seq)) {
      let lo = 0;
      let hi = cm.seqs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cm.seqs[mid]! < r.seq) lo = mid + 1;
        else hi = mid;
      }
      cm.seqs.splice(lo, 0, r.seq);
    }
    cm.bySeq.set(r.seq, r);
  }

  private delMessage(chatId: string, seq: number): void {
    const cm = this.msgs.get(chatId);
    if (!cm || !cm.bySeq.delete(seq)) return;
    cm.seqs.splice(cm.seqs.indexOf(seq), 1);
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return this.get<{ value: T }>('meta', [key])?.value;
  }
  async getSetting<T>(key: string): Promise<T | undefined> {
    return this.get<{ value: T }>('settings', [key])?.value;
  }
  private get<V>(table: TableName, key: StoreKey): V | undefined {
    this.assertOpen();
    const v = this.t<V>(table).get(k(key));
    return v === undefined ? undefined : clone(v);
  }
  private assertOpen(): void {
    if (this.closed) throw new Error('store closed');
  }

  async listChats(): Promise<ChatRecord[]> {
    this.assertOpen();
    return [...this.t<ChatRecord>('chats').values()].map(clone);
  }
  async listMembers(chatId: string): Promise<MemberRecord[]> {
    this.assertOpen();
    return [...this.t<MemberRecord>('members').values()].filter((m) => m.chatId === chatId).map(clone);
  }
  async listAllMembers(): Promise<Map<string, MemberRecord[]>> {
    this.assertOpen();
    const out = new Map<string, MemberRecord[]>();
    for (const m of this.t<MemberRecord>('members').values()) (out.get(m.chatId) ?? out.set(m.chatId, []).get(m.chatId)!).push(clone(m));
    return out;
  }
  async listContacts(): Promise<ContactRecord[]> {
    this.assertOpen();
    return [...this.t<ContactRecord>('contacts').values()].map(clone);
  }
  async getMessage(chatId: string, seq: number): Promise<MessageRecord | undefined> {
    this.assertOpen();
    const r = this.msgs.get(chatId)?.bySeq.get(seq);
    return r ? clone(r) : undefined;
  }
  async hasMessage(chatId: string, seq: number): Promise<boolean> {
    this.assertOpen();
    return this.msgs.get(chatId)?.bySeq.has(seq) ?? false;
  }
  async existingSeqs(chatId: string, seqs: number[]): Promise<Set<number>> {
    this.assertOpen();
    const m = this.msgs.get(chatId)?.bySeq;
    return new Set(m ? seqs.filter((s) => m.has(s)) : []);
  }
  async findMessageByClientId(chatId: string, clientMsgId: string): Promise<MessageRecord | undefined> {
    this.assertOpen();
    for (const r of this.msgs.get(chatId)?.bySeq.values() ?? []) if (r.clientMsgId === clientMsgId) return clone(r);
    return undefined;
  }
  async queryMessages(chatId: string, q: MessageQuery): Promise<MessageRecord[]> {
    this.assertOpen();
    const cm = this.msgs.get(chatId);
    if (!cm || q.limit <= 0) return [];
    const lo = q.afterSeq ?? -Infinity;
    const hi = q.beforeSeq ?? Infinity;
    const out: MessageRecord[] = [];
    const n = cm.seqs.length;
    for (let i = 0; i < n && out.length < q.limit; i++) {
      const seq = cm.seqs[q.order === 'asc' ? i : n - 1 - i]!;
      if (seq > lo && seq < hi) out.push(clone(cm.bySeq.get(seq)!));
    }
    return out;
  }
  async listPending(chatId: string): Promise<PendingRef[]> {
    this.assertOpen();
    return [...this.t<PendingRef>('pending').values()].filter((p) => p.chatId === chatId).sort((a, b) => a.seq - b.seq).map(clone);
  }
  async listOutbox(): Promise<OutboxRecord[]> {
    this.assertOpen();
    return [...this.t<OutboxRecord>('outbox').values()].sort((a, b) => a.ordinal - b.ordinal).map(clone);
  }
  async getSecret(key: string): Promise<SecretRecord | undefined> {
    return this.get<SecretRecord>('secrets', [key]);
  }
  async listSecretKeys(prefix: string): Promise<string[]> {
    this.assertOpen();
    return [...this.t<SecretRecord>('secrets').values()].map((s) => s.key).filter((x) => x.startsWith(prefix)).sort();
  }
  async getDraft(chatId: string): Promise<DraftRecord | undefined> {
    return this.get<DraftRecord>('drafts', [chatId]);
  }
  async listDrafts(): Promise<DraftRecord[]> {
    this.assertOpen();
    return [...this.t<DraftRecord>('drafts').values()].map(clone);
  }

  async apply(ops: StoreOp[]): Promise<void> {
    this.assertOpen();
    // Validate everything first so a bad op cannot leave a half-applied batch.
    for (const op of ops) {
      if (op.op === 'del') checkKey(op.table, op.key);
      else keyOf(op.table, op.value as never);
    }
    for (const op of ops) {
      if (op.op === 'put') {
        const key = keyOf(op.table, op.value as never);
        if (op.table === 'messages') this.putMessage((op.value as MessageRecord).chatId, clone(op.value as MessageRecord));
        else this.t(op.table).set(k(key), clone(op.value));
      } else if (op.table === 'messages') this.delMessage(op.key[0] as string, op.key[1] as number);
      else this.t(op.table).delete(k(op.key));
    }
  }

  async clear(): Promise<void> {
    this.reset();
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

export interface MemoryStoreSnapshot {
  tables: [TableName, Map<string, unknown>][];
  msgs: (readonly [string, MessageRecord[]])[];
}
