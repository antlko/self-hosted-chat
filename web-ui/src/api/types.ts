/** Wire types for docs/BACKEND.md. Binary fields are base64url (no padding); ids are lower-case UUID text. */

export interface WireSpk {
  keyId: number;
  pub: string;
  sig: string;
}

export interface WireBundle {
  deviceId: string;
  userId: string;
  identityPub: string;
  spk: WireSpk;
}

export interface RegisterRequest {
  deviceId: string;
  identityPub: string;
  spk: WireSpk;
  inviteId?: string;
  setupToken?: string;
}

export interface RegisterResponse {
  userId: string;
  deviceId: string;
  role: 'admin' | 'user';
}

/** docs/PROTOCOL.md section 15; every binary field is unpadded base64url. */
export interface PutRecoveryRequest {
  locator: string;
  rkPub: string;
  rka: string;
  rkaSig: string;
  blob: string;
}
export type RecoveryStatusResponse = { exists: false } | { exists: true; createdAt: string };
export interface RecoveryStartResponse {
  userId: string;
  activeDeviceId: string;
  blob: string;
  nonce: string;
}
export interface RecoveryCompleteRequest {
  locator: string;
  nonce: string;
  link: string;
  linkSig: string;
  recoverySig: string;
  deviceId: string;
  identityPub: string;
  spk: WireSpk;
}
export interface RestoreCompleteRequest {
  token: string;
  deviceId: string;
  identityPub: string;
  spk: WireSpk;
}

export interface MeResponse {
  userId: string;
  deviceId: string;
  role: 'admin' | 'user';
  /** Presence opt-out (docs/decisions/ADR-003-presence.md); absent on older servers = on. */
  showPresence?: boolean;
}

/** One peer in GET /api/presence. */
export interface WirePresence {
  userId: string;
  online: boolean;
  lastSeenAt: string | null;
}

/** One live invite of the caller (GET /api/invites). */
export interface WireInviteListItem {
  id: string;
  kind: 'chat' | 'registration';
  chatId: string | null;
  createdAt: string;
  expiresAt: string;
  maxUses: number;
  uses: number;
}

/** One invite of a chat as the admin list returns it (GET /api/chats/{id}/invites): live and dead ones, newest first. */
export interface WireChatInviteItem {
  id: string;
  kind: 'chat';
  chatId: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  maxUses: number;
  uses: number;
  revokedAt: string | null;
  status: 'active' | 'revoked' | 'expired' | 'exhausted';
}

export type ChatKind = 'direct' | 'group';

export interface WireMember {
  userId: string;
  deviceId: string;
  identityPub: string;
  role: 'admin' | 'member';
  joinedSeq: number;
  deliveredSeq: number;
  readSeq: number;
  joinProof?: string;
  invitedBy?: string;
  left: boolean;
  /** Signed continuity links (oldest first, at most 8) from older keys of this user to the announced one; absent when none. Evaluation-time only, never persisted. */
  links?: WireLink[];
}

/** docs/PROTOCOL.md section 14; every binary field is unpadded base64url. */
export interface WireLink {
  kind: 'move' | 'recovery';
  link: string;
  sig: string;
  rka?: string;
  rkaSig?: string;
}

export interface ChatStateFrame {
  t: 'chat_state';
  chatId: string;
  kind: ChatKind;
  lastSeq: number;
  joinedSeq: number;
  members: WireMember[];
}

export type ChatStateBody = Omit<ChatStateFrame, 't'>;

export interface InviteInfo {
  id: string;
  kind: 'chat' | 'registration';
  chatId?: string | null;
  createdBy: string;
  expiresAt: string | number;
  maxUses: number;
  uses: number;
  chatKind?: ChatKind | null;
  inviter: WireBundle;
}

export interface JoinResponse {
  chat: ChatStateBody;
  inviter: WireBundle;
}

export interface WireMsgItem {
  seq: number;
  from: string;
  clientMsgId: string;
  envelope: string;
  ts: number;
}

/** Server -> client frames. */
export type ServerFrame =
  | { t: 'welcome'; serverTime: number; userId: string; deviceId: string; build?: string }
  | { t: 'sent'; clientMsgId: string; chatId: string; seq: number; ts: number }
  | { t: 'msgs'; chatId: string; items: WireMsgItem[]; hasMore: boolean }
  | ({ t: 'msg'; chatId: string } & WireMsgItem)
  | { t: 'dm'; id: number; from: string; chatId: string; payload: string }
  | { t: 'receipt'; chatId: string; userId: string; deliveredSeq: number; readSeq: number }
  | ChatStateFrame
  | { t: 'removed'; chatId: string }
  | { t: 'member'; chatId: string; op: 'join' | 'leave' | 'removed' | 'promoted' | 'demoted'; userId: string; deviceBundle?: WireBundle; joinProof?: string; invitedBy?: string }
  | { t: 'presence'; userId: string; online: boolean; lastSeenAt: string | null }
  | { t: 'typing'; chatId: string; userId: string }
  | { t: 'call'; fromUser: string; fromDevice: string; callId: string; blob: string }
  | { t: 'error'; code: string; ref?: string }
  | { t: 'pong' };

/** Client -> server frames. `ref` is echoed in `error` frames so failures can be attributed. */
export type ClientFrame = { ref?: string } & (
  | { t: 'hello'; cursors: [string, number][]; caps?: string[] }
  | { t: 'send'; chatId: string; clientMsgId: string; envelope: string }
  | { t: 'ack'; chatId: string; deliveredSeq: number }
  | { t: 'read'; chatId: string; readSeq: number }
  | { t: 'dm_ack'; ids: number[] }
  | { t: 'sync_more'; chatId: string; afterSeq: number }
  | { t: 'send_dm'; toDevice: string; chatId: string; payload: string }
  | { t: 'call'; toUser: string; callId: string; blob: string }
  | { t: 'typing'; chatId: string }
  | { t: 'call_seen'; callId: string }
  | { t: 'ping' }
);
