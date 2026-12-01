/** Public types of the QR move (docs/PROTOCOL.md section 16, docs/CLIENT-ENGINE.md "Move to another device"). Types only: the logic is a lazy chunk. */
import type { Session } from '../../session/session';
import type { Ctx } from '../ctx';

/** Why a move stopped. 'cancelled' = the user or the other phone ended it; 'not-ready' = a precondition of the old phone failed. */
export type MoveFailure = 'expired' | 'active' | 'busy' | 'too-large' | 'offline' | 'throttled' | 'refused' | 'cancelled' | 'not-ready' | 'bad-qr' | 'restore-pending' | 'moved' | 'failed';

/** OLD device preconditions (rule: connected, caught up, nothing waiting to be sent, lock secret re-entered). */
export interface MoveReadiness {
  online: boolean;
  caughtUp: boolean;
  outboxEmpty: boolean;
  /** an app lock is set: `start(secret)` needs it */
  lock: boolean;
}

export interface MoveOutState {
  /** idle -> compare (codes on screen) -> waiting (I tapped "match", waiting for the new phone) -> committing -> moved. `failed` ends it. */
  phase: 'idle' | 'compare' | 'waiting' | 'committing' | 'moved' | 'failed';
  /** 6 digits, no separator; present from `compare` on */
  sas?: string;
  reason?: MoveFailure;
}

/** OLD device: scan, compare, commit. Every method is a no-op after a terminal phase. */
export interface MoveOut {
  readonly state: MoveOutState;
  onChange(fn: (s: MoveOutState) => void): () => void;
  readiness(): MoveReadiness;
  /** Checks the preconditions and the lock secret (through the wrong-attempt throttle). Throws EngineError MOVE_FAILED (data.reason 'not-ready', data.missing) or WRONG_PASSPHRASE / LOCK_THROTTLED. */
  start(lockSecret?: string): Promise<void>;
  /** The scanned or pasted QR text. Resolves once the codes are on screen; otherwise state.phase is 'failed' and the promise rejects with EngineError MOVE_FAILED (data.reason). */
  offer(qrText: string): Promise<void>;
  /** "The codes match" on this phone. Commits as soon as the new phone has answered. `prefs` = language, theme and the like (whitelisted by the new phone). */
  confirm(prefs?: Record<string, string>): Promise<void>;
  /** "The codes differ" / cancel: deletes the rendezvous. Nothing is committed. */
  reject(): Promise<void>;
}

export interface MoveInState {
  /** qr (waiting for the old phone) -> compare -> waiting (answer sent) -> finishing (committed: login, package) -> confirm (continue as <name>?) -> done. `failed` ends it. */
  phase: 'starting' | 'qr' | 'compare' | 'waiting' | 'finishing' | 'confirm' | 'done' | 'failed';
  /** the text of the QR code to show */
  qr?: string;
  /** ms epoch the request expires */
  expiresAt?: number;
  sas?: string;
  reason?: MoveFailure;
  /** `failed` after the account was joined: the app must erase this device */
  erase?: boolean;
  /** `confirm`: who this phone is about to become */
  name?: string;
  /** `confirm`: fingerprint of this phone's new identity key (hex) */
  fingerprint?: string;
  /** `done`: false when the state package could not be read (the account works; chats arrive from the server without their previous data) */
  imported?: boolean;
  /** `done`: preferences carried over (language, theme, ...): the app applies them */
  prefs?: Record<string, string>;
}

/** NEW device. */
export interface MoveIn {
  readonly state: MoveInState;
  onChange(fn: (s: MoveInState) => void): () => void;
  /** "The codes match" here: only now is the answer published. */
  confirm(): Promise<void>;
  /** "The codes differ" / cancel / back: deletes the rendezvous and wipes the unfinished keys. In `confirm` phase the account is already logged in: resolves 'erase' and the app erases the device. */
  cancel(): Promise<'wiped' | 'erase'>;
  /** `confirm` phase: "Continue as <name>": imports the package and starts the engine's state. */
  accept(): Promise<void>;
  /** Stops timers (the screen went away); a persisted move stays resumable. */
  dispose(): void;
}

/** What the lazy modules get from the engine. */
export interface MoveHost {
  ctx: Ctx;
  session: Session;
  origin: string;
  stop(): Promise<void>;
  start(): Promise<void>;
  /** NEW device after the commit and login: load state, take the account lock. */
  adopt(): Promise<void>;
  setProfile(p: { name: string; avatar?: string }): Promise<void>;
  /** The old phone could not read the commit reply but the server says this device is retired: report `accountGone: 'moved'` (the app shows the erase button). */
  markMoved(): void;
  /** NEW device: takes the exclusive move lock (false = another tab drives a move). */
  lock(): Promise<boolean>;
  /** NEW device: releases the exclusive move lock taken by `moveIn()`. */
  release(): void;
}
