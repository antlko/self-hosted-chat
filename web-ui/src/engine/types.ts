/** Public engine types: options, events, views. See docs/CLIENT-ENGINE.md. */
import type { EnvSources } from '../api/env';
import type { FetchLike } from '../api/http';
import type { ConnectPhase, ConnectionDiagnostic, ConnectionState, WebSocketFactory } from '../api/ws';
import type { SpkPolicy } from '../session/session';
import type { DecryptBackend } from '../sync/decrypt';
import type { OutgoingStatus } from '../sync/status';
import type { ChatKindT, ChatState, LocalStore, MessageRecord, MessageState, TrustLevel } from '../store/types';
import type { MessageBody, MessageKind } from './body';
import type { EngineErrorCode } from './errors';
import type { LockProvider } from './locks';
import type { Timers } from './util';

export interface HighWaterStore {
  /** False for memory-only stores: marks do not survive a restart, so chains are rotated on the first seal afterwards. */
  readonly durable?: boolean;
  get(key: string): Promise<number | undefined> | number | undefined;
  set(key: string, n: number): Promise<void> | void;
}

export type { ConnectPhase, ConnectionDiagnostic, ConnectionState, OutgoingStatus, TrustLevel, ChatKindT, ChatState, MessageBody, MessageKind, MessageState, MessageRecord };

export interface EngineOptions {
  store: LocalStore;
  /** This app's version tag and build id, announced to contacts inside the sealed profile (ADR-011). Omitted (tests): nothing is announced. */
  appVersion?: { tag: string; build: string };
  /** '' = same origin (browser). Tests: 'http://127.0.0.1:PORT'. No trailing slash. */
  baseUrl?: string;
  /** Exact Origin the server sees (signed into login). Default: `location.origin`. Required outside a browser. */
  origin?: string;
  /** Default: global fetch. Node tests inject a wrapper that adds Origin + cookie jar. */
  fetch?: FetchLike;
  /** Default: `new WebSocket(url)`. Node tests inject a `ws` based factory with Origin + cookie headers. */
  webSocket?: WebSocketFactory;
  /** Default: derived from baseUrl/origin. */
  wsUrl?: string;
  /** online / visibilitychange / pageshow sources. Default: browserEnv(). */
  env?: EnvSources;
  timers?: Timers;
  now?: () => number;
  random?: () => number;
  /** Where decrypt+verify runs. Default: inline on the calling thread; a Worker-backed implementation can be injected. */
  decrypt?: DecryptBackend;
  /** Search-indexing hook: called after decrypted messages were committed locally. */
  onMessagesStored?: (batch: StoredBatch) => void;
  /** PBKDF2 iterations for app-lock (default 600000). Tests lower it. */
  lockIterations?: number;
  /** Minimum iterations accepted when unlocking (default 600000). */
  minIterations?: number;
  /** Test seam for the passkey unlock (default `navigator.credentials`). */
  webauthn?: import('../session/passkey').WebAuthnApi;
  spkPolicy?: Partial<SpkPolicy>;
  /** Sender-key rotation thresholds (defaults: 1000 messages, 7 days). */
  rotation?: { maxMessages?: number; maxAgeMs?: number };
  /** `navigator.storage` equivalent; `persist()` is called (guarded) after onboarding. */
  storage?: { persist?: () => Promise<boolean> } | null;
  /** Monotonic per-chain high-water marks, stored SEPARATELY from the (restorable) store; default: IndexedDB database 'hw', else localStorage, else memory (+ rotate after restart). */
  highWater?: HighWaterStore;
  /** Exclusive per-account lock provider (default: Web Locks). Inject `new MemoryLocks()` to simulate tabs. */
  locks?: LockProvider;
  /** UNSAFE with several tabs: run without Web Locks (tests, single-tab embeds). Default false: without Web Locks the engine is read-only (tabState 'unsupported'). */
  allowUnlockedSingleTab?: boolean;
  /** Catch-up watchdog: a pull (hello page / sync_more) with no reply for this long is re-requested once, then the socket is reconnected (default 8000 ms). */
  syncWatchdogMs?: number;
  /** Cap on stored-but-undecryptable messages per chat before back-pressure (default 2000). */
  maxPending?: number;
  /** Trailing debounce for read cursors (default 300 ms). */
  readDebounceMs?: number;
  /** Coalescing window for delivered acks (default 100 ms). */
  ackDebounceMs?: number;
  /** Delay before re-sending an outbox item the server answered with rate_limited/internal (default 3000 ms). */
  sendRetryMs?: number;
  /** Client-side frame budget (server allows 30/s, burst 60). Default 25/s, burst 50. */
  sendRatePerSec?: number;
  /** Test-only hooks. */
  testHooks?: { dropIncoming?: (frame: { t: string; [k: string]: unknown }) => boolean; /** QR move poll interval (default 2000 ms) */ movePollMs?: number };
}

export interface StoredBatch {
  chatId: string;
  /** Decrypted messages (state 'ok') that were just committed, own and incoming, ascending by seq. */
  messages: MessageRecord[];
}

export interface EngineEvents {
  /** Websocket state. */
  connection: { state: ConnectionState; attempt: number; retryInMs?: number; failures: number; lastFailure: ConnectPhase | null };
  /** Session state changed (unregistered/locked/ready). */
  session: { state: 'unregistered' | 'locked' | 'ready' };
  /** The server refuses this device for good: 'missing' (account unknown after 3 clean 401 logins) or 'disabled' (turned off / deleted) or 'moved' (401 device_retired: the account continues on another device). `null` = fine again. See Engine.accountGone. */
  accountGone: { reason: 'missing' | 'disabled' | 'moved' | null };
  /** History catch-up progress: messages the server has beyond our cursors, in chats that are actively pulling (0 when idle or offline). Re-read with Engine.catchUpOutstanding. Emitted when the number changes (about once per 100 messages while catching up). */
  catchUp: { outstanding: number };
  /** Chat list data changed (order, previews, unread, members, trust, titles). Re-read with listChats()/getChat(). */
  chats: { chatIds: string[] };
  /** Pins or folders changed (Engine.getChatFolders()). Pinned chats' `chats` events follow. */
  chatFolders: Record<string, never>;
  /** Message data changed for a chat. `added`: new rows; `updated`: existing rows changed (decrypted, failed, outbox state);
   *  `status`: only tick state changed (receipts, sent acks). */
  messages: { chatId: string; change: 'added' | 'updated' | 'status'; seqs: number[]; clientMsgIds: string[] };
  /** Messages were turned into tombstones (delete for me / for everyone, local or received). Content, search entries and cached media of these rows must go.
   *  `mediaIds` lists the attachments the erased bodies referenced. Only emitted for rows that were actually changed. */
  deleted: { chatId: string; mode: 'me' | 'all'; seqs: number[]; clientMsgIds: string[]; mediaIds: string[] };
  /** Reactions of some messages changed (received, own echo, queued, or reverted after a refused send). `clientMsgIds`: the TARGET messages; re-read them (they may be outside the latest window: Engine.findMessage). */
  reactions: { chatId: string; clientMsgIds: string[] };
  /** A chat was erased from this device (Engine.deleteChat). `mediaIds`: attachments of its messages (cached decrypted media must go). */
  chatDeleted: { chatId: string; mediaIds: string[] };
  /** Same batches as onMessagesStored. */
  stored: StoredBatch;
  /** A member's identity key changed. Sending to the listed chats is blocked until acceptKeyChange(userId). */
  keyChange: { userId: string; chatIds: string[] };
  /** I was removed from the chat by its admin (or the server says I am not a member). */
  removed: { chatId: string };
  /** A new group member is waiting for vouch/acceptance (see `acceptMember`). */
  newMemberPending: { chatId: string; userId: string };
  /** Tab role changed: only the 'active' engine seals, sends, acks and does key work; 'passive' is read-only until the lock frees; 'unsupported' = no Web Locks (read-only for good). */
  tabState: { state: 'active' | 'passive' | 'unsupported'; lockMode: 'webLocks' | 'memory' | 'none' };
  /** Sender key rotated (policy, removal, rollback, key change). */
  rotation: { chatId: string; reason: RotationReason; skId: number };
  /** Ephemeral call signalling relayed by the server (opaque, sealed by the calls stage). */
  call: { fromUser: string; fromDevice: string; callId: string; blob: Uint8Array };
  /** Presence of direct-chat peers changed (or the connection dropped: `Engine.presenceOf` then answers undefined). Re-read with presenceOf(userId). */
  presence: { userIds: string[] };
  /** The typing state of a direct chat changed (a peer frame, its expiry, a message or a disconnect). Re-read with Engine.isTyping(chatId). */
  typing: { chatId: string };
  /** A profile photo changed: the own one (userIds contains our userId; re-read Engine.getProfile()) or a contact's (also reflected in the `chats` event). */
  profile: { userIds: string[] };
  /** Non-fatal problem worth surfacing or logging (never contains secrets). */
  error: { code: EngineErrorCode | string; message: string; chatId?: string; ref?: string };
}

export type RotationReason = 'removal' | 'leave' | 'periodic-count' | 'periodic-time' | 'rollback' | 'unverifiable' | 'key-change' | 'manual';

export interface MemberView {
  userId: string;
  deviceId: string;
  name?: string;
  /** Profile photo (raw base64 JPEG, already validated) of another member; undefined = none / unknown (show initials). Build the image with `data:image/jpeg;base64,`. */
  avatar?: string;
  /** Short hash of `avatar` (defined exactly when `avatar` is): changes whenever the photo changes. Use it as a cache / change-detection key instead of the 24 KB string. */
  avatarKey?: string;
  /** App version this contact announced (validated; render as TEXT only). undefined = never announced (an older app). */
  app?: { tag: string; build?: string };
  role: 'admin' | 'member';
  left: boolean;
  self: boolean;
  trust: TrustLevel | 'self';
  /** A different key was announced and not accepted yet. */
  keyChanged: boolean;
  /** New/unauthenticated member (group): no sender key is sent to them and their messages wait until a verified inviter vouches or `acceptMember()`. */
  newMemberPending: boolean;
}

export interface ChatSummary {
  chatId: string;
  kind: ChatKindT;
  state: ChatState;
  /** Group name (from the admin's `meta` message), or null. */
  name: string | null;
  /** Display title: group name, else peer name(s) from `profile` messages; null when still unknown. */
  title: string | null;
  /** Direct chats: the peer's profile photo (same format as MemberView.avatar). Groups: the group photo an admin set (or undefined = initials). */
  avatar?: string;
  /** `MemberView.avatarKey` of that peer / of the group photo. */
  avatarKey?: string;
  role: 'admin' | 'member';
  unread: number;
  lastActivityTs: number;
  lastMessage: { kind: MessageKind; preview: string; ts: number; outgoing: boolean; status?: OutgoingStatus } | null;
  members: MemberView[];
  /** No other active member yet ("Waiting for someone to join"). */
  waitingForJoin: boolean;
  /** userIds whose changed key blocks sending; empty = not blocked. */
  blockedBy: string[];
  /** Catch-up of this chat stalled (server kept answering hasMore without progress). */
  syncStalled: boolean;
  draft: string;
  /** Hidden from the main list by the user (this device only). Closed chats are never flagged: they are listed under Archive by their state. */
  archived: boolean;
  /** A contact of this chat moved to a new device (or restored their account) and our verification survived a verified chain: show a one-time notice; `Engine.dismissMoved(userId)`. `verified`: the contact was verified before the move (only then say the verification still holds). */
  moved?: { userId: string; kind: 'move' | 'recovery'; name?: string; verified: boolean };
}

export interface MessageView {
  /** Unique list key: `chatId:seq` for stored messages, `pending:<clientMsgId>` while only in the outbox (it changes once, when the seq is assigned). */
  key: string;
  chatId: string;
  /** null while the message is only in the outbox. */
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  outgoing: boolean;
  ts: number;
  kind: MessageKind;
  body: MessageBody | null;
  /** 'pending-decrypt': stored, waiting for the sender key; 'failed': could not be decrypted/verified (see reason). */
  state: MessageState;
  reason?: string;
  /** Deleted for everyone: a tombstone ("Message deleted"); `body` is null and `kind` is 'unknown'. Messages deleted only for me are never returned. */
  deleted?: boolean;
  /** Tick state; only for own messages. */
  status?: OutgoingStatus;
  /** Outbox failure code for status 'failed'. */
  failure?: string;
  /** Reactions on this message (absent when none): count descending, then earliest first. `userIds` oldest first. `mine`: one of them is me (any of my devices). Includes my queued, unsent reaction. */
  reactions?: { emoji: string; userIds: string[]; mine: boolean }[];
  /** My reaction on this message; `pending`: queued in the outbox, not yet confirmed by the server. */
  myReaction?: { emoji: string; pending: boolean };
}

/** Result of Engine.setReaction. 'unchanged': my effective reaction already equals the request, nothing was sent. 'not-sent': the target is still in the outbox. */
export type ReactionOutcome = 'queued' | 'unchanged' | 'not-found' | 'not-reactable' | 'not-sent';

/** Result of Engine.deleteChat: nothing is erased unless 'deleted'. 'offline'/'failed': the chat was still active and leaving it on the server did not work. */
export type DeleteChatResult = 'deleted' | 'not-found' | 'offline' | 'failed';

/** Per-id result of deleteMessagesForMe / deleteMessagesForEveryone. */
export type DeleteOutcome =
  | 'deleted'
  | 'not-found' // unknown id in this chat, or already deleted
  | 'not-deletable' // calls, group name, profile and similar system messages; messages that could not be decrypted
  | 'not-own' // delete for everyone: only the sender may do it
  | 'not-sent'; // delete for everyone: the message is still in the outbox (no seq yet)
export interface DeleteResult {
  clientMsgId: string;
  outcome: DeleteOutcome;
}

export interface MessagePage {
  /** Ascending by seq; outbox (not yet sequenced) messages come last. */
  messages: MessageView[];
  /** More (older) messages exist locally before the first returned stored message. */
  hasMore: boolean;
}

export interface SafetyInfo {
  userId: string;
  /** 12 groups of 5 digits separated by spaces. */
  digits: string;
  /** "sn1:" + 60 digits, for QR comparison. */
  qrPayload: string;
  trust: TrustLevel;
  /** True when the number was computed for a NEW (unaccepted) key. */
  forPendingKey: boolean;
  fingerprint: string;
}

export interface InvitePreview {
  inviteId: string;
  kind: 'chat' | 'registration';
  chatKind: ChatKindT | null;
  expiresAt: string | number;
  /** Hex fingerprint of the inviter's identity key (already checked against the code). */
  inviterFingerprint: string;
}

/** One live invite of this account (Engine.listInvites). `code` is null for invites whose link was not stored (created before the feature, or on another device). */
export interface InviteLinkView {
  /** base64url invite id. */
  id: string;
  kind: 'chat' | 'registration';
  chatId: string | null;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  uses: number;
  /** The invite code: link = `${origin}/j#${code}`. */
  code: string | null;
}

/** One invite of a chat for its admins (Engine.listChatInvites), live or not. `code` is the locally stored link code (null: created on another device or before it was kept). */
export interface ChatInviteView {
  id: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  uses: number;
  revokedAt: number | null;
  status: 'active' | 'revoked' | 'expired' | 'exhausted';
  code: string | null;
}

export type { PresenceInfo } from './presence';
