/**
 * SealedStore: field-level encryption at the LocalStore boundary (ADR-001).
 * Sensitive fields are replaced by one sealed blob `_s` per record (AES-256-GCM, HKDF(LDK, table) subkey, AAD = table + primary key):
 *   messages.body, outbox.body, chats.name + chats.lastPreview.text, drafts.text, settings.value, meta `rxintents:*` (reaction intents), contacts.name + contacts.avatar.
 * Metadata (ids, seq, ts, kind, state, cursors, key material blobs that are already ciphertext) stays readable by the store.
 */
import { keyOf } from './keys';
import type { ChatRecord, ContactRecord, DraftRecord, LocalStore, MessageQuery, MessageRecord, OutboxRecord, StoreOp, TableName } from './types';

export interface FieldCipher {
  seal(table: string, pk: string, plain: Uint8Array): Promise<Uint8Array>;
  open(table: string, pk: string, blob: Uint8Array): Promise<Uint8Array>;
}

const te = new TextEncoder();
const td = new TextDecoder();
/** meta keys whose values are sealed. */
const SEALED_META = 'rxintents:';
type Rec = Record<string, unknown> & { _s?: Uint8Array };

export class SealedStore implements LocalStore {
  constructor(
    private readonly inner: LocalStore,
    private readonly c: FieldCipher,
  ) {}

  private async sealJson(table: TableName, rec: object, payload: unknown): Promise<Uint8Array> {
    return this.c.seal(table, keyOf(table, rec as never).join('/'), te.encode(JSON.stringify(payload)));
  }
  private async openJson<T>(table: TableName, rec: object, blob: Uint8Array): Promise<T> {
    return JSON.parse(td.decode(await this.c.open(table, keyOf(table, rec as never).join('/'), blob))) as T;
  }

  private async sealOp(op: StoreOp): Promise<StoreOp> {
    if (op.op === 'del') return op;
    const v = op.value as unknown as Rec;
    switch (op.table) {
      case 'messages': {
        const m = v as unknown as MessageRecord;
        if (m.body === null) return op;
        // reactions ride in the same blob (who reacted with what is content); `{ __rx, body }` is unambiguous: a decoded body never has an `__rx` key
        const { reactions, ...plain } = m;
        const payload = reactions?.length ? { __rx: reactions, body: m.body } : m.body;
        return { ...op, value: { ...plain, body: null, _s: await this.sealJson('messages', m, payload) } } as unknown as StoreOp;
      }
      case 'outbox': {
        const o = v as unknown as OutboxRecord;
        return { ...op, value: { ...o, body: null, _s: await this.sealJson('outbox', o, o.body) } } as unknown as StoreOp;
      }
      case 'chats': {
        const ch = v as unknown as ChatRecord;
        const payload = { name: ch.name, text: ch.lastPreview?.text, photo: ch.photo, photoKey: ch.photoKey };
        return { ...op, value: { ...ch, name: undefined, photo: undefined, photoKey: undefined, lastPreview: ch.lastPreview ? { ...ch.lastPreview, text: '' } : undefined, _s: await this.sealJson('chats', ch, payload) } } as unknown as StoreOp;
      }
      case 'drafts': {
        const d = v as unknown as DraftRecord;
        return { ...op, value: { ...d, text: '', _s: await this.sealJson('drafts', d, d.text) } } as unknown as StoreOp;
      }
      case 'settings': {
        const s = v as unknown as { key: string; value: unknown };
        return { ...op, value: { key: s.key, value: { _s: await this.sealJson('settings', s, s.value) } } } as unknown as StoreOp;
      }
      case 'meta': {
        // reaction intents (emoji + user + target id) are content: sealed; every other meta key stays readable
        const m = v as unknown as { key: string; value: unknown };
        if (!m.key.startsWith(SEALED_META)) return op;
        return { ...op, value: { key: m.key, value: { _s: await this.sealJson('meta', m, m.value) } } } as unknown as StoreOp;
      }
      case 'contacts': {
        const ct = v as unknown as ContactRecord;
        if (ct.name === undefined && ct.avatar === undefined && ct.bg === undefined) return op;
        // Name-only records keep the original format (a JSON string); with a photo the payload is {n, a}. Both open to the same fields.
        const payload = ct.avatar === undefined && ct.bg === undefined ? ct.name : { n: ct.name, a: ct.avatar, k: ct.avatarKey, ...(ct.bg !== undefined ? { g: ct.bg } : {}) };
        return { ...op, value: { ...ct, name: undefined, avatar: undefined, avatarKey: undefined, bg: undefined, _s: await this.sealJson('contacts', ct, payload) } } as unknown as StoreOp;
      }
      default:
        return op;
    }
  }

  async apply(ops: StoreOp[]): Promise<void> {
    await this.inner.apply(await Promise.all(ops.map((o) => this.sealOp(o))));
  }

  private async openMsg(m: MessageRecord | undefined): Promise<MessageRecord | undefined> {
    const r = m as Rec | undefined;
    if (!r?._s) return m;
    const { _s, ...rest } = r;
    const p = await this.openJson<MessageRecord['body'] | { __rx: NonNullable<MessageRecord['reactions']>; body: MessageRecord['body'] }>('messages', m!, _s);
    if (p && typeof p === 'object' && '__rx' in p) return { ...(rest as unknown as MessageRecord), body: p.body, reactions: p.__rx };
    return { ...(rest as unknown as MessageRecord), body: p };
  }
  private async openOutbox(o: OutboxRecord): Promise<OutboxRecord> {
    const r = o as unknown as Rec;
    if (!r._s) return o;
    const { _s, ...rest } = r;
    return { ...(rest as unknown as OutboxRecord), body: await this.openJson('outbox', o, _s) };
  }
  private async openChat(ch: ChatRecord): Promise<ChatRecord> {
    const r = ch as unknown as Rec;
    if (!r._s) return ch;
    const { _s, ...rest } = r;
    const p = await this.openJson<{ name?: string; text?: string; photo?: string; photoKey?: string }>('chats', ch, _s);
    const out = rest as unknown as ChatRecord;
    return { ...out, name: p.name, ...(p.photo ? { photo: p.photo, photoKey: p.photoKey } : {}), lastPreview: out.lastPreview ? { ...out.lastPreview, text: p.text ?? '' } : undefined };
  }
  private async openDraft(d: DraftRecord | undefined): Promise<DraftRecord | undefined> {
    const r = d as Rec | undefined;
    if (!r?._s) return d;
    const { _s, ...rest } = r;
    return { ...(rest as unknown as DraftRecord), text: await this.openJson('drafts', d!, _s) };
  }
  private async openContact(ct: ContactRecord): Promise<ContactRecord> {
    const r = ct as unknown as Rec;
    if (!r._s) return ct;
    const { _s, ...rest } = r;
    const v = await this.openJson<string | { n?: string; a?: string; k?: string; g?: string } | undefined>('contacts', ct, _s);
    if (v && typeof v === 'object') return { ...(rest as unknown as ContactRecord), name: v.n, avatar: v.a, ...(v.k ? { avatarKey: v.k } : {}), ...(typeof v.g === 'string' && v.g ? { bg: v.g } : {}) };
    return { ...(rest as unknown as ContactRecord), name: v };
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    const raw = await this.inner.getMeta<T | { _s?: Uint8Array }>(key);
    if (!key.startsWith(SEALED_META) || !raw || typeof raw !== 'object' || !(raw as { _s?: Uint8Array })._s) return raw as T | undefined; // also reads values written before sealing
    return JSON.parse(td.decode(await this.c.open('meta', key, (raw as { _s: Uint8Array })._s))) as T;
  }
  async getSetting<T>(key: string): Promise<T | undefined> {
    const raw = await this.inner.getSetting<{ _s?: Uint8Array } | undefined>(key);
    if (!raw?._s) return raw as T | undefined;
    return JSON.parse(td.decode(await this.c.open('settings', key, raw._s))) as T;
  }

  async listChats(): Promise<ChatRecord[]> {
    return Promise.all((await this.inner.listChats()).map((c) => this.openChat(c)));
  }
  listMembers(chatId: string) {
    return this.inner.listMembers(chatId);
  }
  listAllMembers() {
    return this.inner.listAllMembers(); // members are not sealed (no sensitive fields), exactly like listMembers
  }
  async listContacts(): Promise<ContactRecord[]> {
    return Promise.all((await this.inner.listContacts()).map((c) => this.openContact(c)));
  }
  async getMessage(chatId: string, seq: number) {
    return this.openMsg(await this.inner.getMessage(chatId, seq));
  }
  hasMessage(chatId: string, seq: number) {
    return this.inner.hasMessage(chatId, seq);
  }
  existingSeqs(chatId: string, seqs: number[]) {
    return this.inner.existingSeqs(chatId, seqs);
  }
  async findMessageByClientId(chatId: string, id: string) {
    return this.openMsg(await this.inner.findMessageByClientId(chatId, id));
  }
  async queryMessages(chatId: string, q: MessageQuery): Promise<MessageRecord[]> {
    return Promise.all((await this.inner.queryMessages(chatId, q)).map((m) => this.openMsg(m) as Promise<MessageRecord>));
  }
  listPending(chatId: string) {
    return this.inner.listPending(chatId);
  }
  async listOutbox(): Promise<OutboxRecord[]> {
    return Promise.all((await this.inner.listOutbox()).map((o) => this.openOutbox(o)));
  }
  getSecret(key: string) {
    return this.inner.getSecret(key);
  }
  listSecretKeys(prefix: string) {
    return this.inner.listSecretKeys(prefix);
  }
  async getDraft(chatId: string) {
    return this.openDraft(await this.inner.getDraft(chatId));
  }
  async listDrafts(): Promise<DraftRecord[]> {
    return Promise.all((await this.inner.listDrafts()).map((d) => this.openDraft(d) as Promise<DraftRecord>));
  }
  clear() {
    return this.inner.clear();
  }
  close() {
    return this.inner.close();
  }
}
