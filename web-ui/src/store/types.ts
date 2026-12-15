/**
 * LocalStore: the persistence boundary of the engine (ADR-001). Implementations: IndexedDB (browser)
 * and in-memory (tests). Writes go through `apply()`, which commits a list of operations ATOMICALLY
 * (all or nothing), so "advance chain state + put outbox item" and "store batch + update cursor" are crash-safe.
 * All async crypto is done BEFORE apply(); implementations must not require awaiting anything but their own IO.
 * Returned records are copies: mutating them never changes the store.
 */
import type { MessageBody, MessageKind } from '../engine/body';

export type ChatKindT = 'direct' | 'group';
export type ChatState = 'active' | 'left' | 'removed';
export type TrustLevel = 'verified' | 'vouched' | 'unverified' | 'awaiting' | 'rejected';

export interface ChatRecord {
  chatId: string;
  kind: ChatKindT;
  state: ChatState;
  /** My role in the chat. */
  role: 'admin' | 'member';
  createdAt: number;
  /** Server seq at the time I joined (messages <= joinedSeq are never served to me). */
  joinedSeq: number;
  /** Highest seq seen from the server (frames / acks). */
  serverLastSeq: number;
  /** Highest seq such that every seq in (joinedSeq, cursor] is stored locally. Sent in `hello`. */
  cursor: number;
  /** My own read cursor (highest seq reported as read). */
  readSeq: number;
  name?: string;
  /** Group photo (admin-set, PROTOCOL.md 5h): raw base64 JPEG validated by isValidAvatar, its short hash, and the `at` of the message that set it (ordering). Sealed at rest like `name`. */
  photo?: string;
  photoKey?: string;
  photoAt?: number;
  /** userIds trusted as members OF THIS CHAT (creator/inviter, proof-verified joiners, vouched or explicitly accepted). Undefined = legacy record: everyone trusted. */
  trustedUsers?: string[];
  /** Ordering key for the chat list: newest activity first. */
  lastActivityTs: number;
  lastPreview?: { kind: MessageKind; text: string; ts: number; outgoing: boolean; seq: number | null };
  unread: number;
  /** Which version of MY profile (`rev`) and photo (`avatarRev`) has been queued into this chat. Missing = {1,1} (an upgrade resends nothing); written in the same atomic write as the outbox row. */
  profSent?: { rev: number; avatarRev: number; bg?: true };
}

export interface MemberRecord {
  chatId: string;
  userId: string;
  deviceId: string;
  identityPub: Uint8Array;
  role: 'admin' | 'member';
  joinedSeq: number;
  deliveredSeq: number;
  readSeq: number;
  left: boolean;
  joinProof?: Uint8Array;
  invitedBy?: string;
}

export interface PendingChange {
  identityPub: Uint8Array;
  deviceId: string;
  detectedAt: number;
}

/** What we know about another user's identity (global, not per chat). */
export interface ContactRecord {
  userId: string;
  /** Trusted device + identity key (what we verify signatures with). */
  deviceId: string;
  identityPub: Uint8Array;
  spk?: { keyId: number; pub: Uint8Array; sig: Uint8Array; fetchedAt: number };
  trust: TrustLevel;
  /** A different key was announced by the server: blocks sending until accepted. */
  pendingChange?: PendingChange;
  name?: string;
  /** Profile photo announced by this user (raw base64 JPEG, validated on receipt). Sealed at rest together with `name`. */
  avatar?: string;
  /** Short hash of `avatar`, computed once when a photo is applied (cheap change detection / cache key). Sealed together with the photo. */
  avatarKey?: string;
  /** The contact's profile background (engine/profilebg.ts id, validated on receipt). Sealed with the name and photo. */
  bg?: string;
  /** Server timestamp of the newest profile message applied: an older one arriving later is ignored. */
  profileTs?: number;
  /** The contact's app version as it announced it in a profile (validated tag, e.g. "v1.7.1"), the short build id and the server time it was learned. Plain, like `trust`; never rendered as HTML. */
  app?: string;
  appBuild?: string;
  appAt?: number;
  /** Continuity: ts of the newest link we accepted for this user (monotonic: an older chain can never be adopted again). Plain, like `trust`. */
  linkTs?: number;
  /** Continuity: the key we pinned BEFORE the last verified move. Its messages (not pulled yet) still verify until `until`. Plain, like `identityPub`. */
  prior?: { deviceId: string; identityPub: Uint8Array; until: number };
  /** Continuity: the last verified move/recovery; `noticed` once the user dismissed the notice. */
  moved?: { kind: 'move' | 'recovery'; at: number; noticed?: true; /** the contact was 'verified' when we adopted the key: only then the notice says the verification still holds */ wasVerified?: true };
  /** Chats in which our sender key still has to rotate after the key was adopted (written in the SAME write as the pin; removed one by one, so a crash never rotates a chat twice). */
  rotateOwed?: string[];
  firstSeenAt: number;
}

export type MessageState = 'ok' | 'pending-decrypt' | 'failed';

export interface MessageRecord {
  chatId: string;
  seq: number;
  clientMsgId: string;
  senderDevice: string;
  senderUserId: string;
  ts: number;
  outgoing: boolean;
  state: MessageState;
  kind: MessageKind;
  body: MessageBody | null;
  /** Failure / pending reason code (`no-key`, `untrusted`, CryptoError codes...). */
  reason?: string;
  /** Kept only while state === 'pending-decrypt'. */
  envelope?: Uint8Array;
  /** Tombstone: content erased (body null, kind 'unknown'), the row stays so the seq is still deduplicated and a replay cannot resurrect it.
   *  'all' = deleted for everyone (shown as "Message deleted"); 'me' = deleted on this device only (hidden). */
  deleted?: 'me' | 'all';
  /** Reactions on this message, one slot per reacting user (`u`); `e` '' = removed (kept so an older late reaction cannot bring it back), `at` = sender clock, `s` = seq of the reaction message. At most 256 slots. Sealed at rest with the body. */
  reactions?: { u: string; e: string; at: number; s: number }[];
}

export interface PendingRef {
  chatId: string;
  seq: number;
  senderDevice: string;
}

export interface OutboxRecord {
  clientMsgId: string;
  chatId: string;
  /** Monotonic send order. */
  ordinal: number;
  /** Final encrypted envelope: resent byte-for-byte until acked. Never re-encrypted. */
  envelope: Uint8Array;
  body: MessageBody;
  createdAt: number;
  state: 'pending' | 'failed';
  failure?: string;
  attempts: number;
  /** True while the message is queued but NOT yet sealed (catch-up incomplete); `envelope` is empty. */
  unsealed?: boolean;
}

export interface SecretRecord {
  key: string;
  /** Encrypted with the LDK by the session layer; the store never sees plaintext secrets. */
  blob: Uint8Array;
}

export interface DraftRecord {
  chatId: string;
  text: string;
  updatedAt: number;
}

export interface TableTypes {
  meta: { key: string; value: unknown };
  settings: { key: string; value: unknown };
  chats: ChatRecord;
  members: MemberRecord;
  contacts: ContactRecord;
  messages: MessageRecord;
  pending: PendingRef;
  outbox: OutboxRecord;
  secrets: SecretRecord;
  drafts: DraftRecord;
}
export type TableName = keyof TableTypes;
export type StoreKey = (string | number)[];

export type StoreOp = { [T in TableName]: { op: 'put'; table: T; value: TableTypes[T] } }[TableName] | { op: 'del'; table: TableName; key: StoreKey };

export const put = <T extends TableName>(table: T, value: TableTypes[T]): StoreOp => ({ op: 'put', table, value }) as StoreOp;
export const del = (table: TableName, ...key: (string | number)[]): StoreOp => ({ op: 'del', table, key });

export interface MessageQuery {
  /** Return messages with seq > afterSeq. */
  afterSeq?: number;
  /** Return messages with seq < beforeSeq. */
  beforeSeq?: number;
  limit: number;
  /** 'desc' returns the newest first. */
  order: 'asc' | 'desc';
}

export interface LocalStore {
  getMeta<T = unknown>(key: string): Promise<T | undefined>;
  getSetting<T = unknown>(key: string): Promise<T | undefined>;
  listChats(): Promise<ChatRecord[]>;
  listMembers(chatId: string): Promise<MemberRecord[]>;
  /** Every member row in ONE read, grouped by chat; per chat the same records in the same order as `listMembers` (boot: one read instead of one per chat). */
  listAllMembers(): Promise<Map<string, MemberRecord[]>>;
  listContacts(): Promise<ContactRecord[]>;
  getMessage(chatId: string, seq: number): Promise<MessageRecord | undefined>;
  hasMessage(chatId: string, seq: number): Promise<boolean>;
  /** Which of `seqs` are stored (one transaction; used to dedupe a whole page at once). */
  existingSeqs(chatId: string, seqs: number[]): Promise<Set<number>>;
  findMessageByClientId(chatId: string, clientMsgId: string): Promise<MessageRecord | undefined>;
  queryMessages(chatId: string, q: MessageQuery): Promise<MessageRecord[]>;
  listPending(chatId: string): Promise<PendingRef[]>;
  /** Outbox sorted by ordinal ascending. */
  listOutbox(): Promise<OutboxRecord[]>;
  getSecret(key: string): Promise<SecretRecord | undefined>;
  /** Keys starting with `prefix`, ascending. */
  listSecretKeys(prefix: string): Promise<string[]>;
  getDraft(chatId: string): Promise<DraftRecord | undefined>;
  listDrafts(): Promise<DraftRecord[]>;
  /** Atomic multi-table write. */
  apply(ops: StoreOp[]): Promise<void>;
  /** Delete everything (logout / wipe). */
  clear(): Promise<void>;
  close(): Promise<void>;
}
