/** Shared in-memory state + dependencies handed to the engine services. Internal. */
import type { ApiClient } from '../api/http';
import type { ClientFrame } from '../api/types';
import type { Session } from '../session/session';
import type { DecryptBackend } from '../sync/decrypt';
import type { ChatRecord, ContactRecord, LocalStore, MemberRecord, StoreOp } from '../store/types';
import type { ChatArchive } from './archive';
import type { ChatFolders } from './folders';
import type { ChatService } from './chats';
import type { KeyService } from './keys';
import type { MessageService } from './messages';
import type { OutboxMap } from './outbox-index';
import type { ProfileSync } from './profsync';
import type { EngineEvents, EngineOptions } from './types';
import type { Emitter, KeyedMutex, Pacer, Timers } from './util';

export interface Ctx {
  o: EngineOptions;
  store: LocalStore;
  session: Session;
  api: ApiClient;
  decrypt: DecryptBackend;
  timers: Timers;
  locks: KeyedMutex;
  pacer: Pacer;
  events: Emitter<EngineEvents>;
  now(): number;
  /** Websocket write; false when not connected. */
  send(f: ClientFrame): boolean;
  online(): boolean;
  /** Drop the socket and reconnect through the normal backoff path. */
  reconnect(): void;
  /** False while another tab holds the account lock: no sealing/sending/acking/key work. */
  isActive(): boolean;
  /** No lock provider: re-read sender state from the store before every seal. */
  rereadSender: boolean;

  chats: Map<string, ChatRecord>;
  members: Map<string, Map<string, MemberRecord>>;
  contacts: Map<string, ContactRecord>;
  outbox: OutboxMap;
  drafts: Map<string, string>;

  keys: KeyService;
  chatsvc: ChatService;
  archive: ChatArchive;
  folders: ChatFolders;
  msgs: MessageService;
  profsync: ProfileSync;

  /** Persist and log failures as an `error` event instead of throwing out of event handlers. */
  apply(ops: StoreOp[]): Promise<void>;
  /** apply() that first re-checks the account lock (use after every await in sealing/rotation/distribution paths). */
  applyActive(ops: StoreOp[]): Promise<void>;
  emitChats(...chatIds: string[]): void;
  activeMembers(chatId: string): MemberRecord[];
}
