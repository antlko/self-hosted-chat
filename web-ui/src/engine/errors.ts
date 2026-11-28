/** Typed errors surfaced by the engine API. Messages never contain keys, plaintext or invite secrets. */
export type EngineErrorCode =
  | 'NOT_REGISTERED' // no identity yet: call onboard()
  | 'ALREADY_REGISTERED'
  | 'LOCKED' // app-lock enabled and not unlocked
  | 'WRONG_PASSPHRASE'
  | 'BAD_INVITE' // malformed invite code
  | 'INVITE_INVALID' // expired / revoked / used / unknown
  | 'INVITE_FP_MISMATCH' // inviter key does not match the fingerprint prefix in the code: HARD STOP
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
