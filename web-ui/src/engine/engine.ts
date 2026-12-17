/**
 * Headless client engine: the single public facade used by the UI. See docs/CLIENT-ENGINE.md.
 * Lifecycle: create() -> onboard() (first run) | unlock() (app-lock) -> start() -> ... -> stop().
 */
import { ApiClient, type FetchLike } from '../api/http';
import { browserEnv } from '../api/env';
import type { ClientFrame, ServerFrame } from '../api/types';
import { type ConnectionDiagnostic, type WebSocketFactory, WsClient } from '../api/ws';
import { Session, type LockKind, type LockStatus, type SessionState } from '../session/session';
import { sign } from '../crypto/identity';
import { encodeInvite } from '../crypto';
import { inlineDecryptBackend } from '../sync/decrypt';
import { SealedStore } from '../store/sealed';
import { type StoreOp } from '../store/types';
import { ApiError, EngineError } from './errors';
import { ChatArchive } from './archive';
import { ChatFolders, type ChatFoldersState } from './folders';
import { ChatService } from './chats';
import type { Ctx } from './ctx';
import { InviteLinks } from './invitelinks';
import { KeyService } from './keys';
import { PresenceService, type PresenceInfo } from './presence';
import { TypingService } from './typing';
import { OutboxMap } from './outbox-index';
import { ProfileSync } from './profsync';
import { MessageService } from './messages';
import { type FwdInfo, type MessageBody, type ReplyRef, type TodoItem, type VnoteBody, isValidAvatar, normalizeExtras } from './body';
import { isKnownProfileBg } from './profilebg';
import { sendArticle, sendArticleOp, sendPoll, sendTodo, sendTodoOp, sendVnote, sendVote } from './cards';
import type { MoveIn, MoveOut } from './move/types';
import type { ChatInviteView, ChatSummary, ConnectionState, DeleteChatResult, DeleteResult, EngineEvents, EngineOptions, InviteLinkView, InvitePreview, MessagePage, MessageView, ReactionOutcome, SafetyInfo } from './types';
import { type LockHandle, type LockProvider, defaultLocks, noLocks } from './locks';
import { Emitter, KeyedMutex, Pacer, type Unsubscribe, b64, randomBytes, realTimers, unb64 } from './util';

export interface OnboardInput {
  /** First-run admin setup token (from `/setup#<token>`). Exactly one of setupToken / inviteCode. */
  setupToken?: string;
  /** Invite code (from `/j#<code>`). A chat invite also joins that chat. */
  inviteCode?: string;
  /** Neither of the above: registration without an invite, accepted by the server only in mode `open` (see `registrationMode()`). */
  open?: boolean;
  /** Display name, sent as an encrypted `profile` message to the chats you join. */
  displayName?: string;
  /** Enable the passphrase lock right away (recommended). */
  appLock?: { passphrase: string };
}

/** Longest we wait for the server to revoke the session during logoutAndWipe (the local wipe happens regardless). */
const LOGOUT_TIMEOUT_MS = 4000;
const REQUEUE_MS = 500;
/** Every invite this client creates lives 30 days (the server maximum). */
export const INVITE_TTL_SEC = 30 * 24 * 3600;
/** Consecutive `401 invalid_credentials` logins (fresh challenge each) before the account counts as gone. */
const ACCOUNT_GONE_AFTER = 3;
const FEATURE_RE = /^[a-z][a-z0-9-]{1,23}$/;
// store table names are reserved: a feature blob must never be openable as engine data
const RESERVED = new Set(['settings', 'chats', 'members', 'contacts', 'messages', 'pending', 'outbox', 'secrets', 'drafts']);
function checkFeature(feature: string, label: string): void {
  if (!FEATURE_RE.test(feature) || RESERVED.has(feature) || !label || label.length > 64) throw new EngineError('BAD_ARGUMENT', 'bad feature label');
}

export class Engine {
  readonly events = new Emitter<EngineEvents>();
  private readonly ctx: Ctx;
  private readonly ws: WsClient;
  private readonly session: Session;
  private readonly links: InviteLinks;
  private readonly presence: PresenceService;
  private readonly typing: TypingService;
  private readonly frameMu = new KeyedMutex();
  private loaded = false;
  private gone: 'missing' | 'disabled' | 'moved' | null = null;
  private authFails = 0;
  private deleting = false;
  private loginFlight: Promise<void> | undefined;
  private running = false;
  private spkTimer: unknown;
  private envUnsub: Unsubscribe | undefined;
  private lastSessionState: SessionState;
  private readonly locks: LockProvider | null;
  private tab: 'active' | 'passive' | 'unsupported' = 'passive';
  private acquiring: Promise<void> | undefined;
  private holder: LockHandle | undefined;
  private waitCtl: AbortController | undefined;
  /** A lock we already own (granted or stolen) that is being turned into the 'active' role: refresh + reload state, then activate. */
  private promoting: { ctl: AbortController; done: Promise<void> } | undefined;
  private takingOver: Promise<void> | undefined;
  /** Bumped by stop(): an acquisition that started before it must not queue a waiter afterwards. */
  private epoch = 0;
  /** True from the first acquisition attempt until stop(): the engine wants the lock (queued, promoting or active). */
  private wanted = false;
  private readonly wipeHooks = new Set<() => void | Promise<void>>();
  private readonly origin: string;

  private constructor(opts: EngineOptions, session: Session, origin: string) {
    this.session = session;
    this.origin = origin;
    this.lastSessionState = session.state;
    const timers = opts.timers ?? realTimers;
    const now = opts.now ?? Date.now;
    const fetchImpl: FetchLike = opts.fetch ?? ((url, init) => globalThis.fetch(url, init as RequestInit));
    const api = new ApiClient({
      baseUrl: opts.baseUrl ?? '',
      fetch: fetchImpl,
      reauth: async () => {
        try {
          await this.relogin();
          return true;
        } catch {
          return false;
        }
      },
    });
    const base = opts.baseUrl || origin;
    const wsUrl = opts.wsUrl ?? base.replace(/^http/, 'ws') + '/ws';
    const factory: WebSocketFactory = opts.webSocket ?? ((url) => new WebSocket(url) as unknown as ReturnType<WebSocketFactory>);
    const events = this.events;
    const lp = opts.locks ?? defaultLocks();
    this.locks = lp ?? (opts.allowUnlockedSingleTab ? noLocks : null);
    if (!this.locks) this.tab = 'unsupported';
    // Everything except device keys goes through the sealing store (field-level AES-GCM under an LDK-derived subkey).
    const store = new SealedStore(opts.store, { seal: (t, pk, p) => session.sealRecord(t, pk, p), open: (t, pk, b) => session.openRecord(t, pk, b) });
    const ctx = {
      o: opts,
      store,
      session,
      api,
      decrypt: opts.decrypt ?? inlineDecryptBackend,
      timers,
      locks: new KeyedMutex(),
      pacer: new Pacer(opts.sendRatePerSec ?? 25, 50, now, timers),
      events,
      now,
      send: (f: ClientFrame) => this.tab === 'active' && this.ws.send(f),
      online: () => this.ws.connectionState === 'connected',
      reconnect: () => this.ws.forceReconnect(),
      isActive: () => this.tab === 'active',
      rereadSender: !lp,
      chats: new Map(),
      members: new Map(),
      contacts: new Map(),
      outbox: new OutboxMap(),
      drafts: new Map(),
      apply: async (ops: StoreOp[]) => {
        try {
          await store.apply(ops);
        } catch (e) {
          events.emit('error', { code: 'STORE', message: 'local store write failed' });
          throw new EngineError('STORE', e instanceof Error ? e.message : 'store failure');
        }
      },
      applyActive: async (ops: StoreOp[]) => {
        if (this.tab !== 'active') throw new EngineError('PASSIVE_TAB', 'lost the account lock');
        await ctx.apply(ops);
      },
      emitChats: (...ids: string[]) => {
        if (ids.length) events.emit('chats', { chatIds: ids });
      },
      activeMembers: (chatId: string) => [...(ctx.members.get(chatId)?.values() ?? [])].filter((m) => !m.left),
    } as unknown as Ctx;
    ctx.keys = new KeyService(ctx);
    ctx.chatsvc = new ChatService(ctx);
    ctx.archive = new ChatArchive(ctx, () => this.links);
    ctx.folders = new ChatFolders(ctx);
    ctx.msgs = new MessageService(ctx);
    ctx.profsync = new ProfileSync(ctx);
    this.ctx = ctx;
    this.links = new InviteLinks(ctx);
    this.presence = new PresenceService(ctx);
    this.typing = new TypingService(ctx, this.presence);
    events.on('chats', (p) => this.presence.onChats(p.chatIds));
    events.on('chatDeleted', (p) => void ctx.folders.forgetChat(p.chatId).catch(() => undefined)); // pins and folders never name an erased chat
    events.on('removed', ({ chatId }) => void this.links.forgetChat(chatId));
    const env = opts.env ?? browserEnv();
    ctx.o = { ...opts, env };
    this.ws = new WsClient({
      url: wsUrl,
      factory,
      env,
      timers,
      random: opts.random,
      cursors: () => [...ctx.chats.values()].filter((c) => c.state === 'active').map((c) => [c.chatId, c.cursor] as [string, number]),
      onFrame: (f) => void this.frameMu.run('frames', () => this.handleFrame(f)),
      onState: (state, info) => {
        events.emit('connection', { state, attempt: info.attempt, retryInMs: info.retryInMs, failures: info.failures, lastFailure: info.lastFailure });
      },
      onClosed: () => {
        ctx.msgs.onDisconnected();
        this.presence.onDisconnected();
        this.typing.clear();
      },
      beforeConnect: () => this.ensureSession(),
      dropIncoming: opts.testHooks?.dropIncoming ? (f) => opts.testHooks!.dropIncoming!(f as unknown as { t: string }) : undefined,
    });
  }

  /** Opens the session (loads keys from the store). Does not touch the network. */
  static async create(opts: EngineOptions): Promise<Engine> {
    const origin = opts.origin || opts.baseUrl || globalThis.location?.origin;
    if (!origin) throw new EngineError('BAD_ARGUMENT', 'origin or baseUrl is required outside a browser');
    const session = await Session.open(opts.store, {
      origin,
      now: opts.now,
      lockIterations: opts.lockIterations,
      minIterations: opts.minIterations,
      webauthn: opts.webauthn,
      spkPolicy: opts.spkPolicy,
    });
    const e = new Engine(opts, session, origin);
    if (session.state === 'ready') {
      await e.load();
      await e.acquireRole();
    }
    return e;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    await this.ctx.chatsvc.loadState();
    this.ctx.msgs.init();
    this.loaded = true;
  }

  // ---- session ---------------------------------------------------------------------------------

  get sessionState(): SessionState {
    return this.session.state;
  }
  /** Messages still to be pulled/decrypted in actively catching-up chats (0 when offline or idle). The `catchUp` event reports changes. */
  get catchUpOutstanding(): number {
    return this.ctx.msgs.catchUpOutstanding();
  }
  get connectionState(): ConnectionState {
    return this.ws.connectionState;
  }
  get appLockEnabled(): boolean {
    return this.session.appLockEnabled;
  }
  /** Own identity (public data only). */
  get me(): { userId: string; deviceId: string; role: 'admin' | 'user'; fingerprint: string } {
    return { userId: this.session.userId, deviceId: this.session.deviceId, role: this.session.role, fingerprint: this.session.fingerprintHex };
  }

  private setSessionState(): void {
    if (this.lastSessionState !== this.session.state) {
      this.lastSessionState = this.session.state;
      this.events.emit('session', { state: this.session.state });
    }
  }

  /**
   * First run. Generates the identity, registers with a setup token or an invite code and (for chat invites) joins the chat.
   * For invites the fingerprint check happens BEFORE anything is registered: a mismatch throws INVITE_FP_MISMATCH and changes nothing.
   */
  async onboard(input: OnboardInput): Promise<{ userId: string; role: 'admin' | 'user'; chatId?: string }> {
    if (this.session.state !== 'unregistered') throw new EngineError('ALREADY_REGISTERED');
    if (!!input.setupToken === !!input.inviteCode && !(input.open && !input.setupToken && !input.inviteCode))
      throw new EngineError('BAD_ARGUMENT', 'provide exactly one of setupToken / inviteCode (or open: true)');
    const preview = input.inviteCode ? await this.ctx.chatsvc.previewInvite(input.inviteCode) : undefined;
    await this.session.register(this.ctx.api, { inviteId: preview?.inviteId, setupToken: input.setupToken });
    this.setSessionState();
    await this.load();
    await this.acquireRole();
    // Not awaited: Firefox answers persist() only after the user decides on its permission prompt (never, in automation),
    // and onboarding must not wait for that. The grant does not change anything we do next.
    void this.requestPersistence();
    if (input.appLock) await this.setAppLock({ enabled: true, passphrase: input.appLock.passphrase });
    if (input.displayName) await this.setProfile({ name: input.displayName });
    let chatId: string | undefined;
    if (preview?.kind === 'chat') chatId = await this.ctx.chatsvc.joinWithInvite(input.inviteCode!, preview);
    return { userId: this.session.userId, role: this.session.role, chatId };
  }

  // ---- recovery code (docs/PROTOCOL.md section 15, docs/CLIENT-ENGINE.md) -----------------------------------------

  private async afterRestore(displayName?: string): Promise<{ userId: string; role: 'admin' | 'user' }> {
    this.setSessionState();
    await this.load();
    await this.acquireRole();
    void this.requestPersistence();
    if (displayName?.trim()) await this.setProfile({ name: displayName.trim() });
    return { userId: this.session.userId, role: this.session.role };
  }

  /**
   * New device with a recovery code: a fresh identity continues the account (signed by the recovery key). The device starts EMPTY (no
   * history, no verification marks); chats arrive from the server's `chat_state` on connect. The code is consumed on the server:
   * the UI should offer `createRecovery()` straight away. Errors: RECOVERY_CODE_INVALID (data.reason), RECOVERY_NOT_FOUND, RECOVERY_THROTTLED, OFFLINE, RECOVERY_FAILED.
   */
  async restoreWithCode(code: string, displayName?: string): Promise<{ userId: string; role: 'admin' | 'user' }> {
    if (this.session.state !== 'unregistered') throw new EngineError('ALREADY_REGISTERED');
    await this.session.restoreWithCode(this.ctx.api, code);
    return this.afterRestore(displayName);
  }

  /** New device with the operator's one-time restore link token (`/r#token`). Peers see an ordinary key-change warning. Errors as restoreWithCode (RECOVERY_NOT_FOUND = unknown, used or expired). */
  async restoreWithLink(token: string, displayName?: string): Promise<{ userId: string; role: 'admin' | 'user' }> {
    if (this.session.state !== 'unregistered') throw new EngineError('ALREADY_REGISTERED');
    await this.session.restoreWithLink(this.ctx.api, token);
    return this.afterRestore(displayName);
  }

  private async recoveryCall<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.isNetwork) throw new EngineError('OFFLINE');
      throw new EngineError(e.status === 429 ? 'RECOVERY_THROTTLED' : 'SERVER', `request failed (${e.code})`);
    }
  }

  // ---- QR move (docs/PROTOCOL.md section 16; the logic is a lazy chunk) -----------------------------------------------

  private moveHost() {
    return {
      ctx: this.ctx,
      session: this.session,
      origin: this.origin,
      stop: () => this.stop(),
      start: () => this.start(),
      adopt: () => this.afterRestore().then(() => undefined),
      setProfile: (p: { name: string; avatar?: string }) => this.setProfile(p),
      markMoved: () => this.setAccountGone('moved'),
      lock: async () => {
        if (!this.locks || this.moveLock) return true;
        this.moveLock = (await this.locks.tryAcquire('move-in')) ?? undefined; // an unregistered device holds no account lock
        return !!this.moveLock;
      },
      release: () => {
        this.moveLock?.release();
        this.moveLock = undefined;
      },
    };
  }
  /** OLD device: scan the new phone's QR, compare the six digits, commit. Throws PASSIVE_TAB / LOCKED when the engine cannot act. */
  async moveOut(): Promise<MoveOut> {
    this.guard();
    if (this.session.state !== 'ready') throw new EngineError('LOCKED');
    return (await import('./move/old')).createMoveOut(this.moveHost());
  }
  /** NEW device (no account yet): shows the QR and waits; resumes an unfinished move after a reload. */
  async moveIn(): Promise<MoveIn> {
    return (await import('./move/new')).openMoveIn(this.moveHost());
  }
  private moveLock: LockHandle | undefined;
  /** True when a move of this (still unregistered) device was started and is resumable. */
  async movePending(): Promise<boolean> {
    if (this.session.state !== 'unregistered') return (await this.ctx.o.store.getMeta('moveImport')) !== undefined;
    return this.session.hasKeys && (await this.ctx.o.store.getMeta('move')) !== undefined;
  }

  /** Whether a recovery code exists for this account (`createdAt` in ms). */
  async recoveryStatus(): Promise<{ exists: false } | { exists: true; createdAt: number }> {
    const r = await this.recoveryCall(() => this.ctx.api.getRecovery());
    if (!r.exists) return { exists: false };
    const at = Date.parse(r.createdAt);
    return { exists: true, createdAt: Number.isFinite(at) ? at : 0 };
  }

  /**
   * Creates (or replaces) the recovery code and returns it ONCE, grouped for display (`XXXX XXXX ...`). It is never stored. With an app lock
   * set, `lockSecret` (the PIN / passphrase) is verified first through the wrong-attempt throttle (WRONG_PASSPHRASE / LOCK_THROTTLED);
   * without one it is BAD_ARGUMENT.
   */
  async createRecovery(lockSecret?: string): Promise<{ code: string }> {
    this.guard();
    if (this.session.appLockEnabled) {
      if (!lockSecret) throw new EngineError('BAD_ARGUMENT', 'the app lock secret is required');
      await this.session.verifyAppLock(lockSecret);
    }
    const rc = await import('../crypto/recovery');
    const s = this.session;
    const m = await rc.makeRecovery(s.identity.privateKey, s.userIdBytes, s.deviceIdBytes);
    await this.recoveryCall(() => this.ctx.api.putRecovery({ locator: b64(m.locator), rkPub: b64(m.rkPub), rka: b64(m.rka), rkaSig: b64(m.rkaSig), blob: b64(m.blob) }));
    return { code: rc.formatCode(m.code) };
  }

  /** Removes the recovery code on the server (idempotent). */
  async deleteRecovery(): Promise<void> {
    this.guard();
    await this.recoveryCall(() => this.ctx.api.deleteRecovery());
  }

  /** Ask the browser not to evict our storage. Guarded: missing/failing API is ignored. Returns the grant, or undefined. */
  async requestPersistence(): Promise<boolean | undefined> {
    const s = this.ctx.o.storage === undefined ? (globalThis.navigator as Navigator | undefined)?.storage : this.ctx.o.storage;
    if (!s || typeof s.persist !== 'function') return undefined;
    try {
      return await s.persist();
    } catch {
      return undefined;
    }
  }

  /**
   * App-lock (passphrase-wrapped LDK). WITHOUT it the LDK is wrapped only by a non-extractable key stored next to the data in the
   * same origin storage: that protects against casual reads of the database, NOT against someone with the unlocked device/profile.
   * The UI should offer it during onboarding (`onboard({appLock})`) and keep nagging gently when `appLockStatus.enabled` is false.
   */
  async setAppLock(opts: { enabled: true; passphrase: string } | { enabled: false; passphrase: string }): Promise<void> {
    if (opts.enabled) await this.session.enableAppLock(opts.passphrase);
    else await this.session.disableAppLock(opts.passphrase);
  }
  get appLockStatus(): { enabled: boolean; locked: boolean } {
    return { enabled: this.session.appLockEnabled, locked: this.session.state === 'locked' };
  }
  /** `kind` 'pin' = exactly 6 non-trivial digits (EngineError BAD_ARGUMENT, data.reason 'format' | 'trivial'). Default 'passphrase'. */
  enableAppLock(secret: string, opts: { kind?: LockKind } = {}): Promise<void> {
    return this.session.enableAppLock(secret, opts);
  }
  /** Checks the current lock secret through the wrong-attempt throttle (WRONG_PASSPHRASE / LOCK_THROTTLED), changes nothing. */
  verifyAppLock(secret: string): Promise<void> {
    return this.session.verifyAppLock(secret);
  }
  /** Verifies the current secret (through the wrong-attempt throttle), then rewraps under the new one and kind in one write. */
  changeAppLock(oldSecret: string, newSecret: string, kind: LockKind): Promise<void> {
    return this.session.changeAppLock(oldSecret, newSecret, kind);
  }
  disableAppLock(passphrase: string): Promise<void> {
    return this.setAppLock({ enabled: false, passphrase });
  }
  /** Kind of the active lock; undefined when there is none. */
  get appLockKind(): LockKind | undefined {
    return this.session.lockKind;
  }
  /** Readable while locked: kind, wrong-attempt counter, the time the next attempt is allowed. */
  lockStatus(): Promise<LockStatus> {
    return this.session.lockStatus();
  }
  /** "Erase this device after 10 wrong attempts" (off by default). The UI performs the erase when WRONG_PASSPHRASE carries `data.erase`. */
  setEraseAfterFailures(on: boolean): Promise<void> {
    return this.session.setEraseAfterFailures(on);
  }
  /** Stops the engine and forgets the LDK until unlock(). */
  async lock(): Promise<void> {
    if (!this.session.appLockEnabled) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    await this.stop();
    const c = this.ctx;
    c.decrypt.terminate?.(); // no worker (and no chain keys in it) survives a lock
    c.chats.clear();
    c.members.clear();
    c.contacts.clear();
    c.outbox.clear();
    c.drafts.clear();
    c.keys.reset();
    c.msgs.reset();
    this.presence.reset();
    this.typing.reset();
    this.loaded = false;
    this.session.lock();
    this.setSessionState();
  }
  async unlock(passphrase: string): Promise<void> {
    await this.session.unlock(passphrase);
    this.setSessionState();
    await this.load();
    await this.acquireRole();
  }

  /** Unlocks with the enrolled passkey (WebAuthn PRF); no secret. Errors: PASSKEY_UNSUPPORTED / PASSKEY_CANCELLED / PASSKEY_FAILED; never counted as a wrong attempt. */
  async unlockWithPasskey(): Promise<void> {
    await this.session.unlockWithPasskey();
    this.setSessionState();
    await this.load();
    await this.acquireRole();
  }
  /** Why passkeySupport() said 'no' (empty otherwise). */
  passkeyProbeReason(): string {
    return this.session.passkeyProbeReason();
  }
  /** 'yes' | 'no' | 'unknown' (try it): can a passkey with PRF be made here? */
  passkeySupport(): Promise<'yes' | 'no' | 'unknown'> {
    return this.session.passkeySupport();
  }
  /** Step 1 of adding a passkey: verifies the PIN/passphrase (through the throttle), holds the key for at most 120 s. */
  beginPasskeyEnroll(secret: string): Promise<void> {
    this.guard();
    return this.session.beginPasskeyEnroll(secret);
  }
  /** Step 2: call directly from a user tap. Replaces any existing passkey. */
  finishPasskeyEnroll(): Promise<void> {
    this.guard();
    return this.session.finishPasskeyEnroll();
  }
  /** Removes the passkey (unlocked state; no secret). */
  removePasskey(): Promise<void> {
    this.guard();
    return this.session.removePasskey();
  }
  /** A passkey is enrolled on this device. */
  get appLockPasskey(): boolean {
    return this.session.appLockPasskey;
  }

  /** Server logout + wipe of all local data (identity included: the account is unrecoverable afterwards in v1). */
  async logoutAndWipe(): Promise<void> {
    await this.stop();
    this.ctx.decrypt.terminate?.();
    // features holding their own local data (e.g. the search index) erase it BEFORE the engine's own store goes; never blocks the logout
    for (const h of [...this.wipeHooks]) await Promise.resolve().then(h).catch(() => undefined);
    // server session revoke is best effort: offline or slow servers must never keep the local data alive
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.ctx.api.logout().catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, LOGOUT_TIMEOUT_MS)))]);
    clearTimeout(timer);
    await this.ctx.store.clear();
  }

  /** Registers a hook that runs inside logoutAndWipe(), before the engine's own data is cleared. Failures are swallowed. Returns the unsubscribe. */
  onWipe(hook: () => void | Promise<void>): Unsubscribe {
    this.wipeHooks.add(hook);
    return () => void this.wipeHooks.delete(hook);
  }

  // ---- lifecycle -----------------------------------------------------------------------------------

  /**
   * Account lock (multi-tab). Taken when the engine opens a registered, unlocked session (create/onboard/unlock/start) and held until
   * stop(). Only the holder ('active') seals, sends, acks or does key work. A second engine on the same account becomes 'passive'
   * (read-only, mutating calls throw PASSIVE_TAB) and is promoted automatically when the lock frees: it then reloads its state from the
   * store BEFORE doing anything.
   */
  private acquireRole(): Promise<void> {
    // one in-flight acquisition, registered synchronously: create()/onboard()/unlock()/start() can overlap safely
    this.acquiring ??= this.doAcquire().finally(() => {
      this.acquiring = undefined;
    });
    return this.acquiring;
  }

  private async doAcquire(): Promise<void> {
    if (!this.locks || this.holder || this.waitCtl || this.promoting || this.session.state !== 'ready') return;
    const name = 'engine:' + this.session.userId;
    this.wanted = true;
    const epoch = this.epoch;
    const h = await this.locks.tryAcquire(name);
    if (h) return this.activate(h);
    if (epoch !== this.epoch) return; // stop() ran meanwhile: do not queue for a lock nobody will release
    this.setTab('passive');
    const ctl = (this.waitCtl = new AbortController());
    void this.locks
      .waitAcquire(name, ctl.signal)
      .then((got) => {
        if (this.waitCtl === ctl) this.waitCtl = undefined;
        if (!got) return;
        if (ctl.signal.aborted) return got.release();
        return this.startPromotion((pc) => this.promote(got, pc.signal));
      })
      .catch(() => undefined);
  }

  private startPromotion(run: (ctl: AbortController) => Promise<void>): Promise<void> {
    const ctl = new AbortController();
    const done: Promise<void> = run(ctl)
      .catch((e: unknown) => {
        // failed (steal refused, refresh/load threw; the lock is already released): do not stay without a waiter
        if (!ctl.signal.aborted) this.requeueLater();
        throw e;
      })
      .finally(() => {
        if (this.promoting?.done === done) this.promoting = undefined;
      });
    this.promoting = { ctl, done };
    return done;
  }

  private requeueLater(): void {
    const epoch = this.epoch;
    this.ctx.timers.setTimeout(() => {
      if (epoch === this.epoch && this.wanted && !this.holder && !this.waitCtl && !this.promoting) void this.acquireRole();
    }, REQUEUE_MS); // a delay: a persistent failure must not spin
  }

  /** We own `h` but are not active yet: read what the previous holder wrote BEFORE acting, then activate. */
  private async promote(h: LockHandle, signal: AbortSignal): Promise<void> {
    let lost = false;
    h.onLost(() => void (lost = true)); // stolen again while we were loading
    try {
      await this.session.refresh();
      this.ctx.keys.reset();
      this.ctx.msgs.reset();
      this.loaded = false;
      await this.load(); // state written by the previous holder
    } catch (e) {
      h.release();
      throw e;
    }
    if (signal.aborted) return h.release(); // stop() ran meanwhile
    if (lost) {
      this.promoting = undefined;
      return this.acquireRole();
    }
    this.activate(h);
  }

  /**
   * Makes THIS engine the active one: takes the account lock away from the current holder (which turns passive at once, stops its socket and
   * re-queues), then reloads state from the store (everything the old holder wrote before losing the lock) and activates. No-op when already
   * active; concurrent calls share one run; a normal promotion already in flight is awaited instead of stealing. Rejects with PASSIVE_TAB when
   * Web Locks are unavailable ('unsupported') or this engine is not queued for the lock (stopped / locked / not opened).
   */
  takeOver(): Promise<void> {
    if (this.tab === 'active') return Promise.resolve();
    if (!this.locks || this.tab === 'unsupported') return Promise.reject(new EngineError('PASSIVE_TAB', 'Web Locks unavailable: cannot take over', { tabState: this.tab }));
    this.takingOver ??= this.doTakeOver().finally(() => {
      this.takingOver = undefined;
    });
    return this.takingOver;
  }

  private async doTakeOver(): Promise<void> {
    await this.acquiring;
    if (this.promoting) await this.promoting.done.catch(() => undefined);
    await this.acquiring; // a lock lost during that promotion re-queues
    if (this.tab === 'active') return;
    if (!this.locks || this.session.state !== 'ready' || !this.wanted) throw new EngineError('PASSIVE_TAB', 'engine is not waiting for the account lock', { tabState: this.tab });
    const locks = this.locks;
    const name = 'engine:' + this.session.userId;
    this.waitCtl?.abort(); // our own queued waiter must never be granted on top of the stolen lock
    this.waitCtl = undefined;
    await this.startPromotion(async (pc) => {
      const h = await locks.steal(name);
      if (!h) throw new EngineError('PASSIVE_TAB', 'could not take the account lock', { tabState: this.tab });
      if (pc.signal.aborted) return h.release();
      await this.promote(h, pc.signal);
    });
  }

  private activate(h: LockHandle): void {
    this.holder = h;
    h.onLost(() => this.onLockLost(h));
    this.setTab('active');
    if (this.running) this.beginRunning();
  }

  /** The lock was taken away: stop acting immediately (in-flight seals refuse to apply), then queue for it again. */
  private onLockLost(h: LockHandle): void {
    if (this.holder !== h) return;
    this.holder = undefined;
    this.setTab('passive');
    this.ctx.timers.clearInterval(this.spkTimer);
    this.envUnsub?.();
    this.envUnsub = undefined;
    this.ws.stop();
    this.ctx.msgs.stop();
    void this.acquireRole();
  }

  private setTab(state: 'active' | 'passive' | 'unsupported'): void {
    if (this.tab === state) return;
    this.tab = state;
    this.events.emit('tabState', { state, lockMode: this.locks?.mode ?? 'none' });
  }

  /** 'active' = this engine holds the account lock; 'passive' = another tab/engine does (read-only here). */
  get tabState(): 'active' | 'passive' | 'unsupported' {
    return this.tab;
  }

  private guard(): void {
    if (this.tab !== 'active' && this.session.state !== 'unregistered') throw new EngineError('PASSIVE_TAB', this.tab === 'unsupported' ? 'Web Locks unavailable: engine is read-only' : 'another tab holds the account lock', { tabState: this.tab });
  }

  /** Connects (login if needed) and keeps the connection alive with backoff until stop(). A passive engine connects once promoted. */
  async start(): Promise<void> {
    if (this.session.state === 'unregistered') throw new EngineError('NOT_REGISTERED');
    if (this.session.state === 'locked') throw new EngineError('LOCKED');
    await this.load();
    if (this.running) return;
    this.running = true;
    await this.acquireRole();
    if (this.tab === 'active') this.beginRunning();
    // (a passive engine is started by activate() when promoted)
  }

  private beginRunning(): void {
    if (this.envUnsub) return;
    this.envUnsub = this.ctx.o.env!.onVisibility(() => this.ctx.msgs.onVisibility());
    this.checkSpk();
    this.spkTimer = this.ctx.timers.setInterval(() => this.checkSpk(), this.session.spkPolicy.checkEveryMs);
    this.ws.start();
  }

  async stop(): Promise<void> {
    this.epoch++;
    this.wanted = false;
    this.waitCtl?.abort();
    this.waitCtl = undefined;
    this.promoting?.ctl.abort(); // a promotion / takeOver in flight releases its lock instead of activating
    await this.promoting?.done.catch(() => undefined);
    await this.acquiring; // an acquisition in flight must settle first
    const wasActive = this.tab === 'active';
    if (wasActive) this.tab = 'passive'; // from now on in-flight seals/rotations refuse to apply or send
    if (this.running) {
      this.running = false;
      this.ctx.timers.clearInterval(this.spkTimer);
      this.envUnsub?.();
      this.envUnsub = undefined;
      this.ws.stop();
      this.ctx.msgs.stop();
      this.ctx.keys.clearHeld();
      await this.frameMu.run('frames', async () => undefined);
    }
    await this.ctx.locks.drain(); // every chat mutex (sealInto / trySeal / rotate / distribute) finishes BEFORE the lock is released
    if (this.holder) {
      this.holder.release();
      this.holder = undefined;
    }
    if (wasActive) this.events.emit('tabState', { state: 'passive', lockMode: this.locks?.mode ?? 'none' });
  }

  /** Drop the socket and reconnect through the normal backoff path. */
  reconnect(): void {
    this.ws.forceReconnect();
  }

  /** "Try again" from the UI: retry the connection now (skips the backoff wait; no-op while connected). */
  retryConnection(): void {
    this.ws.manualRetry();
  }

  /** Consecutive failed connection attempts and the phase of the last failure. */
  get connectionDiagnostic(): ConnectionDiagnostic {
    return this.ws.diagnostic;
  }

  private checkSpk(): void {
    if (this.session.state !== 'ready') return;
    void this.session.rotateSpkIfDue(this.ctx.api).catch(() => undefined);
  }

  /** Silent re-login when the cookie is gone (challenge-response, no UI). */
  private async ensureSession(): Promise<void> {
    try {
      await this.ctx.api.me();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await this.relogin();
      else throw e;
    }
  }

  /**
   * Every silent login goes through here (single flight). It also decides "this server no longer knows this account":
   * - `403 disabled` (only answered after a valid signature) -> 'disabled' at once;
   * - `401 invalid_credentials` on ACCOUNT_GONE_AFTER consecutive attempts, each with its own fresh challenge -> 'missing'.
   * A 401 alone can be benign (nonce lost in a server restart, replayed/expired nonce), so one or two never count. Network errors, 5xx, 429,
   * origin_denied, a proxy's own 401 (no `invalid_credentials` body) and any success reset the streak: only an uninterrupted run counts.
   */
  private relogin(): Promise<void> {
    this.loginFlight ??= (async () => {
      try {
        await this.session.login(this.ctx.api);
        this.authFails = 0;
        this.setAccountGone(null);
      } catch (e) {
        const code = e instanceof EngineError && e.code === 'AUTH' ? e.data?.code : undefined;
        if (code === 'disabled') {
          this.authFails = 0;
          this.setAccountGone('disabled');
        } else if (code === 'device_retired') {
          this.authFails = 0; // proven by this device's own key: it moved (or was restored) elsewhere
          this.setAccountGone('moved');
        } else if (code === 'invalid_credentials') {
          if (++this.authFails >= ACCOUNT_GONE_AFTER) this.setAccountGone('missing');
        } else this.authFails = 0;
        throw e;
      } finally {
        this.loginFlight = undefined;
      }
    })();
    return this.loginFlight;
  }

  private setAccountGone(reason: 'missing' | 'disabled' | 'moved' | null): void {
    if (this.deleting && reason) return; // the user asked for the deletion: not news
    if (this.gone === reason) return;
    this.gone = reason;
    this.events.emit('accountGone', { reason });
  }

  /** Why the server refuses this device for good ('missing' = it does not know the account, 'disabled' = turned off / deleted), or null. Clears itself if a login succeeds again. */
  get accountGone(): 'missing' | 'disabled' | 'moved' | null {
    return this.gone;
  }

  /**
   * Deletes the account on the server (`DELETE /api/me`, session cookie only). Works while LOCKED: no keys are needed. Never throws.
   * 'no-session' = the server no longer accepts this device (nothing to delete or no way to prove it), 'last-admin' = refused because
   * this is the last enabled admin, 'offline' = unreachable or an unexpected server answer. When unlocked and the cookie is gone one
   * silent login is tried first; when locked none is (no keys). It does not erase the device: the caller does that afterwards.
   */
  async deleteAccount(): Promise<'deleted' | 'no-session' | 'last-admin' | 'offline'> {
    const attempt = async (): Promise<'deleted' | 'no-session' | 'last-admin' | 'offline' | 'retry'> => {
      try {
        await this.ctx.api.deleteMe();
        return 'deleted';
      } catch (e) {
        if (!(e instanceof ApiError)) return 'offline';
        if (e.isNetwork) return 'offline';
        if (e.status === 400 && e.code === 'last_admin') return 'last-admin';
        if (e.status === 401) return 'retry';
        return 'offline';
      }
    };
    this.deleting = true;
    let r = await attempt();
    if (r === 'retry') {
      if (this.session.state !== 'ready') r = 'no-session';
      else {
        try {
          await this.relogin();
          r = await attempt();
          if (r === 'retry') r = 'no-session';
        } catch (e) {
          r = e instanceof EngineError && e.code === 'AUTH' ? 'no-session' : 'offline';
        }
      }
    }
    if (r === 'deleted') await this.stop(); // the server closes the socket: do not let the reconnect loop report a "disabled" account
    else this.deleting = false;
    return r;
  }

  // ---- frames ------------------------------------------------------------------------------------------

  private async handleFrame(f: ServerFrame): Promise<void> {
    const c = this.ctx;
    try {
      switch (f.t) {
        case 'welcome':
          if (f.userId !== this.session.userId || f.deviceId !== this.session.deviceId) {
            this.events.emit('error', { code: 'AUTH', message: 'server session belongs to a different device' });
            this.ws.stop();
            this.running = false;
            return;
          }
          if (Number.isFinite(f.serverTime) && f.serverTime > 0) this.serverTimeOffset = f.serverTime - Date.now();
          c.msgs.onConnected();
          this.presence.onConnected();
          return;
        case 'presence':
          this.presence.onFrame(f);
          return;
        case 'typing':
          this.typing.onFrame(f);
          return;
        case 'pong':
          c.msgs.onPong();
          void this.announceBuild();
          await this.afterHello();
          void this.session.clearRestorePending();
          return;
        case 'dm':
          await c.keys.receiveDm(f);
          return;
        case 'chat_state':
          await c.chatsvc.applyChatState(f);
          return;
        case 'msgs':
          await c.msgs.onMsgs(f);
          return;
        case 'msg':
          this.typing.onMessage(f.chatId, f.from); // a message from the peer ends "typing"
          await c.msgs.onMsg(f);
          return;
        case 'sent':
          await c.msgs.onSent(f);
          return;
        case 'receipt':
          await c.msgs.onReceipt(f);
          return;
        case 'member':
          await c.chatsvc.onMemberFrame(f);
          return;
        case 'removed':
          await c.chatsvc.markClosed(f.chatId, 'removed');
          return;
        case 'call':
          try {
            this.events.emit('call', { fromUser: f.fromUser, fromDevice: f.fromDevice, callId: f.callId, blob: unb64(f.blob) });
          } catch {
            /* malformed blob: drop */
          }
          return;
        case 'error':
          await c.msgs.onError(f);
          return;
      }
    } catch (e) {
      this.events.emit('error', { code: e instanceof EngineError ? e.code : 'INTERNAL', message: `frame ${f.t} failed: ${e instanceof Error ? e.name : 'error'}` });
    }
  }

  /** Runs once the hello burst (dms, chat_states, first msgs pages) has been processed. */
  private afterHello(): Promise<void> {
    const c = this.ctx;
    if (!c.online()) return Promise.resolve();
    return (async () => {
      for (const chat of c.chats.values()) if (chat.state === 'active' && c.keys.distributionOwed(chat.chatId)) await c.keys.distribute(chat.chatId);
      for (const chat of c.chats.values()) if (chat.state === 'active') await c.msgs.trySeal(chat.chatId);
      await c.keys.drainHeld();
      c.keys.flushDmAcks();
      c.msgs.kick();
    })();
  }

  // ---- chats ----------------------------------------------------------------------------------------------

  /** Chat list, newest activity first. */
  listChats(): ChatSummary[] {
    return this.ctx.chatsvc.list();
  }
  getChat(chatId: string): ChatSummary | undefined {
    return this.ctx.chatsvc.summary(chatId);
  }
  /** `direct` (2 members) or `group` (<= 50, creator is admin). */
  createChat(kind: 'direct' | 'group', name?: string): Promise<string> {
    this.guard();
    return this.ctx.chatsvc.createChat(kind, name);
  }
  /** New invite (admin only). The code goes into the link fragment: `https://host/j#<code>`. */
  async createInvite(chatId: string, expiresInSec: number = INVITE_TTL_SEC): Promise<{ code: string; inviteId: string; expiresAt: number }> {
    this.guard();
    const r = await this.ctx.chatsvc.createInvite(chatId, expiresInSec);
    await this.links.remember(r.inviteId, r.code, 'chat', chatId); // so Settings can list it with Copy/Share
    return r;
  }
  /** Admin only: a registration invite (default 30 days, single use). The link is stored like chat invites. */
  async createRegistrationInvite(opts: { expiresInSec?: number; maxUses?: number } = {}): Promise<{ code: string; inviteId: string; expiresAt: number }> {
    this.guard();
    const c = this.ctx;
    const id = randomBytes(16);
    const secret = randomBytes(16);
    let resp: { expiresAt: string | number };
    try {
      resp = await c.api.createRegistrationInvite(b64(id), opts.expiresInSec ?? INVITE_TTL_SEC, opts.maxUses ?? 1);
    } catch (e) {
      if (e instanceof ApiError) throw new EngineError(e.isNetwork ? 'OFFLINE' : e.status === 403 ? 'NOT_ADMIN' : 'SERVER', `request failed (${e.code})`);
      throw e;
    }
    const code = encodeInvite({ inviteId: id, secret, fpPrefix: c.session.fingerprint.slice(0, 16) });
    await this.links.remember(b64(id), code, 'registration', null);
    return { code, inviteId: b64(id), expiresAt: typeof resp.expiresAt === 'number' ? resp.expiresAt : Date.parse(resp.expiresAt) };
  }
  /** Deletes an invite (by invite id or by full code). Already gone on the server (404) counts as success. Also forgets its stored link. */
  revokeInvite(idOrCode: string): Promise<void> {
    this.guard();
    return this.links.revoke(idOrCode);
  }
  /** This account's live invites (chat and registration), newest first, with the stored link code when this device has it. Prunes stored links of dead invites. */
  listInvites(): Promise<InviteLinkView[]> {
    return this.links.list();
  }
  /** Group admins: every invite of the chat (active, revoked, expired, used up), newest first, with the stored link code where this device has it. */
  listChatInvites(chatId: string): Promise<ChatInviteView[]> {
    return this.links.listChat(chatId);
  }
  /** Group admins: hard-deletes an inactive invite (revoke an active one with revokeInvite first; an active one throws INVITE_ACTIVE). */
  purgeInvite(id: string): Promise<void> {
    this.guard();
    return this.links.purge(id);
  }
  /** Safe before registration. How this server takes new people: `open` (anyone), `invite` (needs a link) or `closed`. Throws OFFLINE without a connection. */
  async registrationMode(): Promise<'open' | 'invite' | 'closed'> {
    try {
      return (await this.ctx.api.registrationMode()).mode;
    } catch (e) {
      if (e instanceof ApiError && !e.isNetwork && e.status !== 429) throw new EngineError('SERVER', `request failed (${e.code})`);
      throw new EngineError('OFFLINE');
    }
  }
  /** Fingerprint-checked lookup (throws INVITE_FP_MISMATCH on mismatch). Safe before registration. */
  async previewInvite(code: string): Promise<InvitePreview> {
    const { info: _info, ...p } = await this.ctx.chatsvc.previewInvite(code);
    void _info;
    return p;
  }
  /** Already-registered users: join the chat behind an invite. Returns the chatId. */
  joinWithInvite(code: string): Promise<string> {
    this.guard();
    return this.ctx.chatsvc.joinWithInvite(code);
  }
  async leaveChat(chatId: string): Promise<void> {
    this.guard();
    await this.ctx.chatsvc.leaveChat(chatId);
    await this.links.forgetChat(chatId); // the server revoked our invites for this chat
  }
  /** Hides an ACTIVE chat from the main list on this device (not synced). A new incoming message brings it back. Closed chats are always under Archive. */
  archiveChat(chatId: string): Promise<void> {
    this.guard();
    return this.ctx.archive.archive(chatId);
  }
  unarchiveChat(chatId: string): Promise<void> {
    this.guard();
    return this.ctx.archive.unarchive(chatId);
  }
  /** Pinned chats and folders ("tabs") of this device (not synced). Replaced on every change, never mutated; the `chatFolders` event says it changed. */
  getChatFolders(): ChatFoldersState {
    return this.ctx.folders.get();
  }
  /** Pins a chat to the top of a tab: `folderId` null/undefined = the "All" tab. At most 5 per tab (`BAD_ARGUMENT`, data {max}); the chat must be in the folder. */
  pinChat(chatId: string, folderId?: string | null): Promise<void> {
    this.guard();
    return this.ctx.folders.pin(chatId, folderId);
  }
  unpinChat(chatId: string, folderId?: string | null): Promise<void> {
    this.guard();
    return this.ctx.folders.unpin(chatId, folderId);
  }
  /** Name 1-30 characters (trimmed, spaces collapsed), at most 20 folders. Returns the new folder id. */
  createChatFolder(name: string, chatIds: string[] = []): Promise<string> {
    this.guard();
    return this.ctx.folders.createFolder(name, chatIds);
  }
  renameChatFolder(folderId: string, name: string): Promise<void> {
    this.guard();
    return this.ctx.folders.renameFolder(folderId, name);
  }
  deleteChatFolder(folderId: string): Promise<void> {
    this.guard();
    return this.ctx.folders.deleteFolder(folderId);
  }
  /** Replaces the chats of a folder (chats that drop out lose their pin there). */
  setChatFolderChats(folderId: string, chatIds: string[]): Promise<void> {
    this.guard();
    return this.ctx.folders.setFolderChats(folderId, chatIds);
  }
  reorderChatFolders(folderIds: string[]): Promise<void> {
    this.guard();
    return this.ctx.folders.reorderFolders(folderIds);
  }
  /** The automatic categories of a folder (every 1:1 chat / every group; union with the explicit choice). Pins that no longer belong to it are dropped. */
  setChatFolderFilters(folderId: string, filters: { direct: boolean; groups: boolean }): Promise<void> {
    this.guard();
    return this.ctx.folders.setFolderFilters(folderId, filters);
  }
  /** Order of the tabs including the built-in "All" tab (id `'all'`); persisted (`allIndex`). */
  reorderChatTabs(tabIds: string[]): Promise<void> {
    this.guard();
    return this.ctx.folders.reorderTabs(tabIds);
  }
  /** New display order of the pinned chats of a tab (`folderId` null/undefined = "All"); persisted on this device. */
  reorderPinnedChats(chatIds: string[], folderId?: string | null): Promise<void> {
    this.guard();
    return this.ctx.folders.reorderPins(chatIds, folderId);
  }
  /**
   * Erases a chat from THIS device (messages, outbox, drafts, keys, invite links, search entries, cached media) and remembers its id so the
   * server cannot bring it back. A closed chat is erased directly. An ACTIVE chat is left on the server first; if that fails
   * ('offline' | 'failed') nothing is erased. Nothing is deleted for the other members.
   */
  async deleteChat(chatId: string): Promise<DeleteChatResult> {
    this.guard();
    const c = this.ctx;
    const chat = c.chats.get(chatId);
    if (!chat) return 'not-found';
    if (chat.state === 'active') {
      try {
        await this.leaveChat(chatId);
      } catch (e) {
        if (e instanceof EngineError && e.code === 'NOT_FOUND') await c.chatsvc.markClosed(chatId, 'left'); // the server does not count us as a member any more
        else return e instanceof EngineError && e.code === 'OFFLINE' ? 'offline' : 'failed';
      }
    }
    try {
      await c.archive.erase(chatId);
    } catch {
      return 'failed';
    }
    return 'deleted';
  }
  /** Search-index entries of deleted chats that still have to be removed (durable). Ids up to `upTo` are stale; later ones belong to a re-joined chat. */
  pendingChatPurges(): { chatId: string; upTo: number }[] {
    return this.ctx.archive.pendingPurges();
  }
  ackChatPurge(chatId: string): Promise<void> {
    this.guard();
    return this.ctx.archive.ackPurge(chatId);
  }
  /** Group admin only: removes the member, rotates our sender key and redistributes it to the remaining members. */
  removeMember(chatId: string, userId: string): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.removeMember(chatId, userId);
  }

  /** Group admin only: promote (`admin`) or demote (`member`) another active member. Throws NOT_ADMIN / NOT_GROUP / NOT_FOUND (no such active member) / ApiError from the server. */
  setMemberRole(chatId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.setMemberRole(chatId, userId, role);
  }

  /** Group admin only: set (`photo` = raw base64 JPEG accepted by `isValidAvatar`) or remove (null) the group photo for every member. Read it back as `ChatSummary.avatar`. */
  setGroupPhoto(chatId: string, photo: string | null): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.setGroupPhoto(chatId, photo);
  }

  getSafetyNumber(userId: string): Promise<SafetyInfo> {
    return this.ctx.chatsvc.getSafetyNumber(userId);
  }
  /** After the user compared the number (or scanned the QR: pass the scanned payload; returns false on mismatch). */
  verifyContact(userId: string, scannedQr?: string): Promise<boolean> {
    this.guard();
    return this.ctx.chatsvc.verifyContact(userId, scannedQr);
  }
  /** Explicitly trust a new group member nobody vouched for (see MemberView.newMemberPending); they then receive our sender key. */
  acceptMember(chatId: string, userId: string): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.acceptMember(chatId, userId);
  }
  /** Accept a changed identity key (unblocks sending; level becomes 'unverified'; sender keys rotate). */
  acceptKeyChange(userId: string): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.acceptKeyChange(userId);
  }

  /** Dismiss the one-time notice of `ChatSummary.moved` (persisted: it is not shown again for that move). */
  dismissMoved(userId: string): Promise<void> {
    this.guard();
    return this.ctx.chatsvc.dismissMoved(userId);
  }

  // ---- messages -----------------------------------------------------------------------------------------------

  /** Queues a text message (optionally a reply and/or a forward header); resolves with its clientMsgId once it is sealed and persisted in the outbox. */
  sendText(chatId: string, text: string, opts?: { reply?: ReplyRef; fwd?: FwdInfo }): Promise<string> {
    this.guard();
    if (typeof text !== 'string' || text.length === 0) throw new EngineError('BAD_ARGUMENT', 'empty message');
    const extras = normalizeExtras(opts);
    if (!extras) throw new EngineError('BAD_ARGUMENT', 'invalid reply or forward info');
    return this.ctx.msgs.enqueue(chatId, { v: 1, t: 'text', text, ...extras });
  }
  /**
   * One stored (or still queued) message of a chat, for resolving a reply quote at render time. `null` when unknown, deleted only for me, or a
   * control message. A message deleted for everyone IS returned (`deleted: true`, body null): the quote then shows "Message deleted".
   */
  findMessage(chatId: string, clientMsgId: string): Promise<MessageView | null> {
    return this.ctx.msgs.findView(chatId, clientMsgId);
  }
  retrySend(clientMsgId: string): Promise<void> {
    this.guard();
    return this.ctx.msgs.retry(clientMsgId);
  }
  discardFailed(clientMsgId: string): Promise<void> {
    this.guard();
    return this.ctx.msgs.discard(clientMsgId);
  }
  /**
   * "Delete for me": erases the messages on THIS device only (ids = clientMsgIds of stored messages, 1..200). Nothing is sent.
   * Resolves with one outcome per distinct id; unknown / system / undecryptable rows are reported, never thrown.
   * Emits `messages` (updated), `deleted` (search index + media cache must forget the rows) and `chats`.
   */
  deleteMessagesForMe(chatId: string, ids: string[]): Promise<DeleteResult[]> {
    this.guard();
    return this.ctx.msgs.deleteForMe(chatId, ids);
  }
  /**
   * "Delete for everyone": own, already sequenced messages only. Queues a `delete` message (outbox, resent byte-for-byte) and then
   * replaces the rows with tombstones locally. Per id: 'deleted' | 'not-own' | 'not-sent' (still in the outbox) | 'not-deletable' | 'not-found'.
   * Throws EngineError for chat-level problems only (NOT_FOUND, CHAT_CLOSED, KEY_CHANGE_BLOCKED, PASSIVE_TAB, BAD_ARGUMENT); then nothing changed.
   */
  deleteMessagesForEveryone(chatId: string, ids: string[]): Promise<DeleteResult[]> {
    this.guard();
    return this.ctx.msgs.deleteForEveryone(chatId, ids);
  }
  /**
   * Set (`emoji` from REACTIONS_KNOWN) or clear (`null`) MY reaction on a message: one reaction per person per message. Queues a sender-key `reaction` message.
   * 'queued' | 'unchanged' (my effective reaction already equals it; nothing sent) | 'not-found' | 'not-reactable' (tombstone, system or unreadable row) | 'not-sent' (target still in the outbox).
   * Throws EngineError: BAD_ARGUMENT (emoji / id), NOT_FOUND (chat), NOT_REGISTERED, PASSIVE_TAB, CHAT_CLOSED, KEY_CHANGE_BLOCKED. Emits `reactions`; the view shows the queued reaction at once (`myReaction.pending`).
   */
  setReaction(chatId: string, clientMsgId: string, emoji: string | null): Promise<ReactionOutcome> {
    this.guard();
    return this.ctx.msgs.setReaction(chatId, clientMsgId, emoji);
  }
  /** Search-index removals not yet acknowledged (durable: a delete can arrive while the index is closed). */
  pendingIndexRemovals(): Promise<{ chatId: string; seqs: number[] }[]> {
    return this.ctx.msgs.listIndexRemovals();
  }
  ackIndexRemovals(chatId: string, seqs: number[]): Promise<void> {
    this.guard();
    return this.ctx.msgs.ackIndexRemovals(chatId, seqs);
  }
  /** Newest `n` stored messages ascending + outbox messages last. */
  loadLatest(chatId: string, n: number): Promise<MessagePage> {
    return this.ctx.msgs.loadLatest(chatId, n);
  }
  /** `n` messages older than `seq`, ascending. */
  loadBefore(chatId: string, seq: number, n: number): Promise<MessagePage> {
    return this.ctx.msgs.loadBefore(chatId, seq, n);
  }
  /** Which chat is on screen. Read receipts are only sent for it. Pass null when leaving. */
  setOpenChat(chatId: string | null): void {
    this.ctx.msgs.setOpenChat(chatId);
  }
  /** Viewport signal: message `seq` is visible. Combined with app visibility and the open chat, debounced 300 ms. */
  reportViewed(chatId: string, seq: number): void {
    if (this.tab !== 'active') return; // passive tabs never send read receipts
    this.ctx.msgs.reportViewed(chatId, seq);
  }
  setDraft(chatId: string, text: string): Promise<void> {
    this.guard();
    return this.ctx.msgs.setDraft(chatId, text);
  }

  // ---- profile / calls -----------------------------------------------------------------------------------------

  async getProfile(): Promise<{ name: string; avatar?: string; bg?: string; bgShare?: boolean } | undefined> {
    const p = await this.ctx.store.getSetting<{ name: string; avatar?: string; bg?: string; bgShare?: boolean }>('profile');
    if (!p) return undefined;
    const bg = isKnownProfileBg(p.bg) ? p.bg : undefined; // the revision counters stay internal
    return { name: p.name, ...(p.avatar === undefined ? {} : { avatar: p.avatar }), ...(bg ? { bg } : {}), ...(p.bgShare ? { bgShare: true } : {}) };
  }
  /** A contact's profile background (a PROFILE_BG_IDS id) or undefined. Synchronous and cheap: use it for rendering (re-read on the `profile` event). */
  contactBackground(userId: string): string | undefined {
    const bg = this.ctx.contacts.get(userId)?.bg;
    return isKnownProfileBg(bg) ? bg : undefined;
  }
  /**
   * My profile background ('' = none) and whether my contacts see it (ADR-016). Stored on this device either way; only the id is sent, only while `share`
   * is true, in the profile messages of every active chat. Turning sharing off (or clearing the background) after it was shared retracts it.
   */
  async setProfileBackground(bg: string, share: boolean): Promise<void> {
    this.guard();
    if (bg !== '' && !isKnownProfileBg(bg)) throw new EngineError('BAD_ARGUMENT', 'bad background');
    if (!(await this.getProfile())?.name) throw new EngineError('BAD_ARGUMENT', 'no profile yet: set a name first');
    const write = this.profileWrites.then(() => this.ctx.profsync.saveBackground(bg, share));
    this.profileWrites = write.then(() => undefined, () => undefined);
    if (await write) await this.flushProfile();
  }
  /** A contact's profile photo (raw base64 JPEG, validated when received), or undefined. Synchronous and cheap: use it for rendering (re-read on the `profile` event). */
  contactAvatar(userId: string): string | undefined {
    return this.ctx.contacts.get(userId)?.avatar;
  }
  /**
   * Stores the profile and sends it (encrypted) into every active chat: the name everywhere, the photo at once to the most recently active chats and lazily to the rest.
   * `avatar`: undefined = keep the current photo, '' = remove it, else a raw base64 JPEG (see isValidAvatar; <= 24,000 characters).
   * Calls made while a send is running are coalesced: the chats receive the latest stored profile once more, not one message per call.
   */
  async setProfile(p: { name: string; avatar?: string }): Promise<void> {
    this.guard();
    if (!p.name || p.name.length > 200) throw new EngineError('BAD_ARGUMENT', 'bad name');
    if (p.avatar !== undefined && p.avatar !== '' && !isValidAvatar(p.avatar)) throw new EngineError('BAD_ARGUMENT', 'bad avatar');
    // read-modify-write under a chain: a name-only call that overlaps a photo save must read the photo, never write the old one back
    const write = this.profileWrites.then(() => this.ctx.profsync.save(p)); // bumps rev / avatarRev, see profsync.ts
    this.profileWrites = write.catch(() => undefined);
    await write;
    return this.flushProfile();
  }
  private buildAnnounced = false;
  /** Once per engine run (after the first hello): a build the contacts have not been told about is announced with the next profile items. */
  private async announceBuild(): Promise<void> {
    if (this.buildAnnounced || !this.ctx.o.appVersion) return;
    this.buildAnnounced = true;
    try {
      const write = this.profileWrites.then(() => this.ctx.profsync.noteBuild());
      this.profileWrites = write.then(() => undefined, () => undefined);
      if (await write) await this.flushProfile();
    } catch {
      this.buildAnnounced = false; // locked / store fault: the next pong tries again
    }
  }
  private profileWrites: Promise<void> = Promise.resolve();
  private profileFlight: Promise<void> | null = null;
  private profileDirty = false;
  private flushProfile(): Promise<void> {
    if (this.profileFlight) {
      this.profileDirty = true;
      return this.profileFlight;
    }
    const run = async (): Promise<void> => {
      await null; // `profileFlight` is assigned before anything below can finish
      try {
        do {
          this.profileDirty = false;
          await this.ctx.profsync.fanOut(); // light to every chat that is behind, heavy to the most recently active ones (profsync.ts)
        } while (this.profileDirty);
      } finally {
        this.profileFlight = null;
      }
    };
    return (this.profileFlight = run());
  }
  private serverTimeOffset = 0;
  /** Server clock (ms): the local clock corrected by the offset the last `welcome` reported. Stored message timestamps are server time. */
  serverNow(): number {
    return Date.now() + this.serverTimeOffset;
  }
  /** Ephemeral call relay (opaque blob, <= 32 KiB). Returns false when offline. */
  sendCallSignal(toUser: string, callId: string, blob: Uint8Array): boolean {
    if (this.tab !== 'active') return false;
    return this.ctx.send({ t: 'call', toUser, callId, blob: b64(blob) });
  }

  // ---- presence (docs/decisions/ADR-003-presence.md) ---------------------------------------------------------

  /**
   * Presence of a direct-chat peer as the server last told us: undefined = show nothing (hidden by the peer, never connected, we hide
   * ours, or this client is not connected right now: nothing stale is ever shown). Updates arrive as the `presence` event.
   */
  presenceOf(userId: string): PresenceInfo | undefined {
    return this.presence.of(userId);
  }
  /** Fetches presence of all visible direct-chat peers from the server (also done automatically on every connect). Empty when we hide ours. */
  getPresence(): Promise<(PresenceInfo & { userId: string })[]> {
    return this.presence.refresh();
  }
  /** Own setting "show when I was online" (default true). Reciprocal: when off, the server also tells us nothing about others. */
  getShowPresence(): Promise<boolean> {
    return this.presence.loadSetting();
  }
  setShowPresence(show: boolean): Promise<void> {
    return this.presence.setShow(show);
  }

  // ---- typing (docs/decisions/ADR-004-typing.md) ---------------------------------------------------------------

  /** Tell the peer of a direct chat that the user is typing (call on every input; throttled inside, a no-op when not allowed or offline). */
  notifyTyping(chatId: string): void {
    this.typing.notify(chatId);
  }
  /** True while the peer of a direct chat is typing. Updates arrive as the `typing` event. */
  isTyping(chatId: string): boolean {
    return this.typing.isTyping(chatId);
  }

  // ---- public facade for features (S9): replaces `internals` ------------------------------------------------------

  /** Queues any already-validated message body (media sends use this). Resolves with the clientMsgId once persisted in the outbox. */
  enqueueBody(chatId: string, body: MessageBody): Promise<string> {
    this.guard();
    return this.ctx.msgs.enqueue(chatId, body);
  }

  // ---- cards (ADR-015): checklist, poll, article, and their hidden event rows ---------------------------------------

  /** Queues a checklist (`items` 1..50 with unique `[a-z0-9]{1,8}` ids, see `newItemId`). `fwd` is the forward header of a fresh unchecked copy. Invalid input: BAD_ARGUMENT, nothing queued. */
  sendTodo(chatId: string, t: { title: string; items: TodoItem[]; shared: boolean }, opts?: { reply?: ReplyRef; fwd?: FwdInfo }): Promise<string> {
    this.guard();
    return sendTodo(this, chatId, t, opts);
  }
  /** Queues a checklist event (`check` / `add` / `set`); `id` = the checklist's clientMsgId, `from` its real author. Sent hidden (`h:1`). The feature layer chooses `at` and checks rights. */
  sendTodoOp(chatId: string, op: Parameters<typeof sendTodoOp>[2]): Promise<string> {
    this.guard();
    return sendTodoOp(this, chatId, op);
  }
  /** Queues a poll (2..10 options). A poll carries `reply` only; passing `fwd` is BAD_ARGUMENT (polls are not forwardable). */
  sendPoll(chatId: string, p: { q: string; opts: string[]; multi: boolean }, opts?: { reply?: ReplyRef }): Promise<string> {
    this.guard();
    return sendPoll(this, chatId, p, opts);
  }
  /** Queues the author's edit of an article (`op:'set'` with the new title and text); `id` = the article's clientMsgId, `from` its real author. Sent hidden (`h:1`). */
  sendArticleOp(chatId: string, op: Parameters<typeof sendArticleOp>[2]): Promise<string> {
    this.guard();
    return sendArticleOp(this, chatId, op);
  }
  /** Queues a vote (`ch` = chosen option indexes, `[]` takes it back) or the poll author's `end: true`. Sent hidden (`h:1`). */
  sendVote(chatId: string, v: Parameters<typeof sendVote>[2]): Promise<string> {
    this.guard();
    return sendVote(this, chatId, v);
  }
  /** Queues an article (markdown `md`, the whole body must stay under 60 000 bytes: MESSAGE_TOO_LARGE). */
  sendArticle(chatId: string, a: { title: string; md: string }, opts?: { reply?: ReplyRef; fwd?: FwdInfo }): Promise<string> {
    this.guard();
    return sendArticle(this, chatId, a, opts);
  }
  /** Queues a round video message (ADR-015 / PROTOCOL 5l) for an already uploaded media blob: mp4/webm, <= 24 MiB, duration 0..150 s, side 96..720. Invalid body, `reply` or `fwd`: BAD_ARGUMENT, nothing queued. */
  sendVnote(chatId: string, body: VnoteBody): Promise<string> {
    this.guard();
    return sendVnote(this, chatId, body);
  }
  /** One card event row (`todo_op` / `vote`) of a chat, still queued (`seq` null) or stored; null otherwise. Events are invisible to `findMessage` / `loadLatest`. */
  findEvent(chatId: string, clientMsgId: string): Promise<MessageView | null> {
    return this.ctx.msgs.findEvent(chatId, clientMsgId);
  }
  /** Stored card event rows with seq > `upTo`, ascending, reading at most `maxScan` rows newest -> oldest. `newest` is the next `upTo`; `capped` = older rows were skipped. */
  scanEvents(chatId: string, upTo: number, maxScan: number): Promise<{ rows: (MessageView & { senderDevice: string })[]; newest: number; capped: boolean }> {
    return this.ctx.msgs.scanEvents(chatId, upTo, maxScan);
  }

  /** Queues the (sealed) call-invite message of a 1:1 call. */
  sendCallMessage(chatId: string, c: { callId: string; callKey: string; video: boolean; hb?: boolean }): Promise<string> {
    this.guard();
    return this.ctx.msgs.enqueue(chatId, { v: 1, t: 'call', callId: c.callId, callKey: c.callKey, video: c.video, ...(c.hb ? { hb: 1 as const } : {}) });
  }

  /** ECDSA-sign `data` with this device's identity key (call signalling). */
  signWithIdentity(data: Uint8Array): Promise<Uint8Array> {
    return sign(this.session.identity.privateKey, data);
  }

  /**
   * The identity key and device of a known contact, or null when unknown or when a changed key is awaiting acceptance (then no signed
   * signalling is allowed).
   */
  peerIdentityPub(userId: string): { identityPub: Uint8Array; deviceId: string } | null {
    const c = this.ctx.contacts.get(userId);
    if (!c || c.pendingChange) return null;
    return { identityPub: c.identityPub, deviceId: c.deviceId };
  }

  /** Short-lived TURN credentials (404 -> ApiError when the server has no TURN). */
  turnCredentials(): Promise<{ username: string; password: string; ttl: number; urls: string[]; direct?: boolean; stun?: string[] }> {
    return this.ctx.api.turn();
  }

  /**
   * Seals a small feature secret (e.g. an index master key) with the account key. Domain-separated by `feature` + `label`
   * (AES-GCM, AAD = both), so one feature cannot open another's blob.
   */
  async sealForFeature(feature: string, label: string, plain: Uint8Array): Promise<Uint8Array> {
    checkFeature(feature, label);
    return this.session.sealRecord(feature, label, plain);
  }
  async openForFeature(feature: string, label: string, blob: Uint8Array): Promise<Uint8Array> {
    checkFeature(feature, label);
    return this.session.openRecord(feature, label, blob);
  }

  /** Every event, e.g. for a store/signal bridge: `engine.subscribe((type, payload) => ...)`. */
  subscribe(listener: <K extends keyof EngineEvents>(type: K, payload: EngineEvents[K]) => void): Unsubscribe {
    return this.events.onAny(listener as (t: keyof EngineEvents, p: EngineEvents[keyof EngineEvents]) => void);
  }

  /** Diagnostics for tests ONLY; a lint rule + test forbid it outside engine/ and *.test.* files. Features use the public methods above. */
  get internals(): { ctx: Ctx } {
    return { ctx: this.ctx };
  }
}

export const createEngine = Engine.create;
