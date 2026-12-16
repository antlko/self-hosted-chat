/** Typed errors surfaced by the engine API. Messages never contain keys, plaintext or invite secrets. */
export type EngineErrorCode =
  | 'NOT_REGISTERED' // no identity yet: call onboard()
  | 'ALREADY_REGISTERED'
  | 'LOCKED' // app-lock enabled and not unlocked
  | 'WRONG_PASSPHRASE' // wrong passphrase or PIN; data {failures, nextAllowedAt, erase}
  | 'LOCK_THROTTLED' // too many wrong attempts: refused without running the KDF; data {until, failures}
  | 'PASSKEY_UNSUPPORTED' // no WebAuthn PRF here (or the rpId differs from this origin)
  | 'PASSKEY_CANCELLED' // the user dismissed the prompt; never counted as a wrong attempt
  | 'PASSKEY_FAILED' // the passkey is gone, the PRF output did not decrypt, or the authenticator errored
  | 'BAD_INVITE' // malformed invite code
  | 'INVITE_INVALID' // expired / revoked / used / unknown
  | 'INVITE_FP_MISMATCH' // inviter key does not match the fingerprint prefix in the code: HARD STOP
  | 'INVITE_ACTIVE' // purge refused: the invite still works (revoke it first)
  | 'ALREADY_MEMBER'
  | 'CHAT_FULL'
  | 'REGISTRATION_REJECTED' // setup token / invite refused by the server
  | 'KEY_CHANGE_BLOCKED' // a member's identity key changed and was not accepted yet
  | 'PASSIVE_TAB' // another tab/engine holds the account lock: this one is read-only
  | 'CHAT_CLOSED' // left / removed
  | 'NOT_FOUND'
  | 'NOT_ADMIN'
  | 'NOT_GROUP'
  | 'MESSAGE_TOO_LARGE'
  | 'BAD_ARGUMENT'
  | 'RECOVERY_CODE_INVALID' // the typed recovery code is malformed (checked offline); data {reason: 'empty'|'length'|'chars'|'checksum', got?, at?}
  | 'RECOVERY_NOT_FOUND' // the server does not know this code (or the link): deliberately generic, never says which
  | 'RECOVERY_THROTTLED' // 429: too many attempts, try later
  | 'RECOVERY_FAILED' // the server refused the final step; data {code, status}
  | 'MOVE_FAILED' // QR move (docs/PROTOCOL.md 16): data {reason: MoveFailure, missing?: 'offline'|'syncing'|'outbox'}
  | 'AUTH' // session could not be (re)established
  | 'OFFLINE' // network unreachable for a REST call
  | 'SERVER' // unexpected server answer
  | 'STORE' // local store failure
  | 'INTERNAL';

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  /** Structured, non-secret details (e.g. `{ userIds }` for KEY_CHANGE_BLOCKED). */
  readonly data?: Readonly<Record<string, unknown>>;
  constructor(code: EngineErrorCode, message?: string, data?: Record<string, unknown>) {
    super(message ?? code);
    this.name = 'EngineError';
    this.code = code;
    this.data = data;
  }
}

/** REST failure with the server's error code (`{"error":"<code>"}`), or status 0 for network failure. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`api ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
  get isNetwork(): boolean {
    return this.status === 0;
  }
}
