/**
 * Device identity, local data key (LDK), app-lock and silent re-login.
 *
 * Persistent record (store meta key `device`): non-extractable IK/SPK private keys and a non-extractable AES-GCM
 * "device key" (all CryptoKey objects, stored by structured clone), the LDK wrapped by the device key (or, with
 * app-lock enabled, only by the passphrase blob from crypto/ldk). The device-key wrapping is defence in depth only
 * (same origin storage); the app-lock passphrase is the real gate.
 */
import {
  type Bytes,
  type Identity,
  PBKDF2_ITERATIONS,
  PIN_PBKDF2_ITERATIONS,
  CryptoError,
  createSignedPrekey,
  fingerprint,
  generateIdentity,
  randomBytes,
  sign,
  unwrapLdk,
  unwrapLdkPrf,
  wrapLdk,
  wrapLdkPrf,
} from '../crypto';
import type { ApiClient } from '../api/http';
import type { WireSpk } from '../api/types';
import { ApiError, EngineError } from '../engine/errors';
import { ascii, b64, bytesToUuid, concat, hex, isUuid, newUuid, unb64, uuidToBytes } from '../engine/util';
import { type LocalStore, del, put } from '../store/types';
import { ERASE_AFTER, type LockMirror, type LockState, ZERO_LOCK_STATE, browserMirror, delayAfter, mergeLockStates, parseLockState } from './lockstate';
import { type LockKind, PIN_LEN, pinProblem } from './pin';
import { PASS_MIN_LEN, passphraseProblem } from './passphrase';
import { type WebAuthnApi, browserWebAuthn, createPrf, currentRpId, forget, getPrf, probeReason, probeSupport } from './passkey';

export type { LockKind } from './pin';
/** What the lock screen needs to know, readable while locked. */
export interface LockStatus {
  enabled: boolean;
  kind: LockKind;
  failures: number;
  /** absolute ms epoch; 0 or in the past = attempts are allowed */
  nextAllowedAt: number;
  eraseAfter10: boolean;
  /** A passkey is enrolled AND usable on this origin (rpId matches). Readable while locked. */
  passkey: boolean;
}

export type SessionState = 'unregistered' | 'locked' | 'ready';

export interface SpkRecord {
  keyId: number;
  privateKey: CryptoKey;
  pub: Bytes;
  sig: Bytes;
  createdAt: number;
  /** Set when a newer prekey replaced this one; the private key is deleted 30 days later. */
  retiredAt?: number;
  /** True once the server accepted it (persist-then-publish: a published key's private half is never lost). */
  published: boolean;
}

export interface PasskeyRecord {
  v: 1;
  credId: Bytes;
  rpId: string;
  /** PRF eval.first input */
  salt: Bytes;
  blob: Bytes;
  /** authenticatorData BS flag at creation: a synced (cloud-backed) passkey */
  backedUp: boolean;
  createdAt: number;
}

interface DeviceRecord {
  version: 1;
  deviceId: string;
  registered: boolean;
  userId?: string;
  role?: 'admin' | 'user';
  identityPrivate: CryptoKey;
  identityPub: Bytes;
  spks: SpkRecord[];
  deviceKey: CryptoKey;
  /** nonce(12) || AES-GCM(deviceKey, LDK). Absent while app-lock is enabled. */
  ldkWrapped?: Bytes;
  /** crypto/ldk blob (PBKDF2 + AES-GCM). Present iff app-lock is enabled. */
  ldkLock?: Bytes;
  /** What the lock secret is. Absent on devices locked before PINs existed = 'passphrase'. Written together with `ldkLock`. */
  lockKind?: LockKind;
  /** Optional second wrap of the SAME LDK under a WebAuthn PRF key (crypto/ldkPrf). Local only; the passphrase/PIN wrap stays mandatory. */
  ldkPasskey?: PasskeyRecord;
  /** A restore request (recovery code / admin link) was sent and its answer never arrived: the next attempt first checks whether it landed. */
  restoreSent?: boolean;
  /** Set by a restore, cleared when the first hello burst has been processed: chats first seen in it start at the server's last seq (no history). */
  restorePending?: boolean;
  createdAt: number;
}

export interface SpkPolicy {
  /** Rotate the signed prekey when the newest one is older than this (default 7 days). */
  rotateAfterMs: number;
  /** Delete a retired prekey's private key this long after retirement (default 30 days). */
  retainRetiredMs: number;
  /** How often the engine re-evaluates the policy while running (default 6 h). */
  checkEveryMs: number;
}
export const DEFAULT_SPK_POLICY: SpkPolicy = { rotateAfterMs: 7 * 86_400_000, retainRetiredMs: 30 * 86_400_000, checkEveryMs: 6 * 3_600_000 };

export interface SessionOptions {
  now?: () => number;
  /** PBKDF2 iterations when enabling app-lock. Default 600000 (docs/ARCHITECTURE.md); tests lower it. */
  lockIterations?: number;
  /** Minimum iterations accepted when unwrapping (downgrade guard). Default 600000. */
  minIterations?: number;
  /** PBKDF2 iterations for a PIN lock. Default 1,000,000; tests lower it (falls back to `lockIterations`). */
  pinIterations?: number;
  /** Second copy of the throttle state (default: localStorage when there is one). `null` = none. */
  lockMirror?: LockMirror | null;
  /** Test seam: the key derivation + unwrap (default `unwrapLdk`). */
  kdf?: (secret: string, blob: Uint8Array, opts: { minIterations: number }) => Promise<Bytes>;
  spkPolicy?: Partial<SpkPolicy>;
  /** Test seam for the passkey unlock (default `navigator.credentials`). */
  webauthn?: WebAuthnApi;
  /** The exact `Origin` the server sees; signed into the login challenge. */
  origin: string;
}

/** How long the raw LDK may be held between beginPasskeyEnroll and finishPasskeyEnroll. */
export const PASSKEY_HOLD_MS = 120_000;
const AAD_DEV = ascii('ldk-dev-v1');
const aadRec = (label: string): Bytes => ascii('rec-v1:' + label);

export class Session {
  private rec: DeviceRecord | undefined;
  private ldkKey: CryptoKey | undefined;
  private ldkHkdf: CryptoKey | undefined;
  private readonly recKeys = new Map<string, CryptoKey>();
  private ik: Identity | undefined;
  private fp: Bytes | undefined;
  readonly spkPolicy: SpkPolicy;
  private lockChain: Promise<unknown> = Promise.resolve();
  private readonly mirror: LockMirror | undefined;
  private held: { ldk: Bytes; timer: ReturnType<typeof setTimeout> } | undefined;
  private enrolling = false;

  private constructor(
    private readonly store: LocalStore,
    private readonly o: SessionOptions,
  ) {
    this.spkPolicy = { ...DEFAULT_SPK_POLICY, ...o.spkPolicy };
    this.mirror = o.lockMirror === null ? undefined : (o.lockMirror ?? browserMirror());
  }

  static async open(store: LocalStore, o: SessionOptions): Promise<Session> {
    const s = new Session(store, o);
    s.rec = await store.getMeta<DeviceRecord>('device');
    if (s.rec) await s.hydrate();
    return s;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private async hydrate(): Promise<void> {
    const r = this.rec!;
    this.ik = { privateKey: r.identityPrivate, publicRaw: r.identityPub };
    this.fp = await fingerprint(r.identityPub);
    if (r.ldkWrapped && !r.ldkLock) {
      const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.ldkWrapped.slice(0, 12), additionalData: AAD_DEV }, r.deviceKey, r.ldkWrapped.slice(12));
      await this.setLdk(new Uint8Array(raw));
    }
  }

  /** Re-read the device record from the store (another tab may have rotated prekeys etc.). */
  async refresh(): Promise<void> {
    const r = await this.store.getMeta<DeviceRecord>('device');
    if (!r) return;
    const locked = !!this.rec && !this.ldkKey; // no record before: not locked, just not created yet in this tab
    this.rec = r;
    await this.hydrate();
    if (locked) this.ldkKey = undefined;
  }

  get state(): SessionState {
    if (!this.rec || !this.rec.registered) return 'unregistered';
    return this.ldkKey ? 'ready' : 'locked';
  }
  get hasKeys(): boolean {
    return !!this.rec;
  }
  get appLockEnabled(): boolean {
    return !!this.rec?.ldkLock;
  }
  /** 'passphrase' | 'pin' while the app lock is on; undefined otherwise. A lock without the field is a passphrase. */
  get lockKind(): LockKind | undefined {
    return this.rec?.ldkLock ? (this.rec.lockKind ?? 'passphrase') : undefined;
  }
  /** True when a passkey is enrolled (regardless of origin). */
  get appLockPasskey(): boolean {
    return !!this.rec?.ldkLock && !!this.rec.ldkPasskey;
  }
  private passkeyUsable(): boolean {
    const p = this.rec?.ldkPasskey;
    return !!this.rec?.ldkLock && !!p && p.rpId === currentRpId();
  }
  get userId(): string {
    return this.need().userId ?? '';
  }
  get deviceId(): string {
    return this.need().deviceId;
  }
  get role(): 'admin' | 'user' {
    return this.need().role ?? 'user';
  }
  get identity(): Identity {
    this.need();
    return this.ik!;
  }
  get identityPub(): Bytes {
    return this.need().identityPub;
  }
  get fingerprint(): Bytes {
    this.need();
    return this.fp!;
  }
  get fingerprintHex(): string {
    return hex(this.fingerprint);
  }
  get deviceIdBytes(): Bytes {
    return uuidToBytes(this.deviceId);
  }
  get userIdBytes(): Bytes {
    return uuidToBytes(this.userId);
  }
  get spks(): readonly SpkRecord[] {
    return this.need().spks;
  }
  get latestSpk(): SpkRecord {
    const published = this.need().spks.filter((s) => s.published);
    return published.reduce((a, b) => (b.keyId > a.keyId ? b : a));
  }
  spkById(keyId: number): SpkRecord | undefined {
    return this.need().spks.find((s) => s.keyId === keyId);
  }

  private need(): DeviceRecord {
    if (!this.rec) throw new EngineError('NOT_REGISTERED');
    return this.rec;
  }

  private async persist(): Promise<void> {
    await this.store.apply([put('meta', { key: 'device', value: this.rec })]);
  }

  // ---- first run ----------------------------------------------------------------------------

  /** Generates IK, SPK 1, the device key and the LDK and persists them (unregistered). Idempotent. */
  async createKeys(): Promise<void> {
    if (this.rec) return;
    const deviceId = newUuid();
    const identity = await generateIdentity(false);
    const spk = await createSignedPrekey(identity, uuidToBytes(deviceId), 1, false);
    const deviceKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const ldk = randomBytes(32);
    const nonce = randomBytes(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: AAD_DEV }, deviceKey, ldk));
    this.rec = {
      version: 1,
      deviceId,
      registered: false,
      identityPrivate: identity.privateKey,
      identityPub: identity.publicRaw,
      spks: [{ keyId: 1, privateKey: spk.privateKey, pub: spk.publicRaw, sig: spk.signature, createdAt: this.now(), published: false }],
      deviceKey,
      ldkWrapped: concat(nonce, ct),
      createdAt: this.now(),
    };
    await this.setLdk(ldk);
    ldk.fill(0);
    await this.persist();
    await this.hydrate();
  }

  /** Registers the device. `inviteId` (base64url) or `setupToken`. Recovers if a previous attempt succeeded but its reply was lost. */
  async register(api: ApiClient, creds: { inviteId?: string; setupToken?: string }): Promise<void> {
    await this.createKeys();
    const r = this.need();
    if (r.registered) throw new EngineError('ALREADY_REGISTERED');
    const spk = r.spks[0]!;
    try {
      const resp = await api.register({
        deviceId: r.deviceId,
        identityPub: b64(r.identityPub),
        spk: { keyId: spk.keyId, pub: b64(spk.pub), sig: b64(spk.sig) },
        ...(creds.inviteId ? { inviteId: creds.inviteId } : {}),
        ...(creds.setupToken ? { setupToken: creds.setupToken } : {}),
      });
      r.userId = resp.userId;
      r.role = resp.role;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.isNetwork) throw new EngineError('OFFLINE');
      if (e.status === 409) {
        // Same deviceId already registered: an earlier attempt landed. Prove key possession by logging in.
        const me = await this.login(api);
        r.userId = me.userId;
        r.role = 'user';
      } else {
        throw new EngineError('REGISTRATION_REJECTED', `registration refused (${e.code})`, { code: e.code, status: e.status });
      }
    }
    r.registered = true;
    spk.published = true;
    await this.persist();
  }

  // ---- restore on a new device (recovery code / admin restore link; docs/PROTOCOL.md section 15) -----------------

  /** True from a successful restore until the first hello burst is processed (see DeviceRecord.restorePending). */
  get restorePending(): boolean {
    return !!this.rec?.restorePending;
  }
  async clearRestorePending(): Promise<void> {
    if (!this.rec?.restorePending) return;
    delete this.rec.restorePending;
    await this.persist();
  }

  /** Fresh keys exactly like registration (or the unregistered ones an earlier failed attempt left), then the request carrying them. */
  private async prepareRestore(): Promise<DeviceRecord> {
    await this.createKeys();
    const r = this.need();
    if (r.registered) throw new EngineError('ALREADY_REGISTERED');
    return r;
  }

  private persistRestored(r: DeviceRecord, resp: { userId: string; role: 'admin' | 'user' }): Promise<void> {
    r.userId = resp.userId;
    r.role = resp.role;
    r.registered = true;
    r.spks[0]!.published = true;
    delete r.restoreSent;
    r.restorePending = true;
    return this.persist();
  }

  /**
   * A previous restore request got no definitive answer: did it land? A login with this device's key proves it (the cookie is set as a side
   * effect). ONLY the server's "no such device" (401 invalid_credentials) clears the flag; a 429, 5xx, proxy error or network failure keeps it and
   * throws OFFLINE (retry later), because the single-use code or link may already be spent.
   */
  private async finishIfLanded(api: ApiClient, r: DeviceRecord): Promise<boolean> {
    if (!r.restoreSent) return false;
    try {
      const me = await this.login(api);
      const info = await api.me();
      await this.persistRestored(r, { userId: me.userId, role: info.role });
      return true;
    } catch (e) {
      if (e instanceof EngineError && e.code === 'AUTH' && e.data?.code === 'invalid_credentials') {
        delete r.restoreSent; // the server does not know this device: the request never landed
        await this.persist();
        return false;
      }
      throw e instanceof EngineError && e.code === 'OFFLINE' ? e : new EngineError('OFFLINE', 'could not check whether the restore landed');
    }
  }

  /** Sends the final request. The flag is cleared only by a 4xx answer (refused before anything changed); a network failure or 5xx keeps it. */
  private async sendRestore<T>(r: DeviceRecord, call: () => Promise<T>): Promise<T> {
    r.restoreSent = true;
    await this.persist();
    try {
      return await call();
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        delete r.restoreSent;
        await this.persist();
      }
      throw e;
    }
  }

  private restoreError(e: unknown, notFound: 'RECOVERY_NOT_FOUND'): EngineError {
    if (e instanceof EngineError) return e;
    if (e instanceof ApiError) {
      if (e.isNetwork || e.status >= 500) return new EngineError('OFFLINE');
      if (e.status === 429) return new EngineError('RECOVERY_THROTTLED');
      if (e.status === 400 && e.code === 'bad_link') return new EngineError('RECOVERY_FAILED', 'link refused (clock?)', { code: 'bad_link', status: 400 }); // this phone's clock is behind the last link
      if (e.status === 404) return new EngineError(notFound);
      return new EngineError('RECOVERY_FAILED', `restore refused (${e.code})`, { code: e.code, status: e.status });
    }
    return new EngineError('INTERNAL');
  }

  /**
   * New device + recovery code: fresh identity, SPK, device id and LDK (as in registration), then start/complete. The code is checked
   * offline first (RECOVERY_CODE_INVALID with data.reason). A wrong code and an unknown account are the same RECOVERY_NOT_FOUND.
   * On success the record is persisted exactly as `register` does, plus `restorePending` (the new device has no history).
   */
  async restoreWithCode(api: ApiClient, code: string): Promise<void> {
    const rc = await import('../crypto/recovery');
    const dec = await rc.decodeCode(code);
    if (!dec.ok) {
      throw new EngineError('RECOVERY_CODE_INVALID', 'recovery code is not valid', { reason: dec.reason, ...('got' in dec ? { got: dec.got } : {}), ...('at' in dec ? { at: dec.at } : {}) });
    }
    const keys = await rc.deriveKeys(dec.secret);
    dec.secret.fill(0);
    const r = await this.prepareRestore();
    if (await this.finishIfLanded(api, r)) {
      keys.wrapKey.fill(0);
      return;
    }
    const locator = b64(keys.locator);
    let rk: CryptoKey;
    let start: Awaited<ReturnType<ApiClient['recoveryStart']>>;
    let activeDeviceId: string;
    try {
      start = await api.recoveryStart(locator);
      if (!isUuid(start.userId) || !isUuid(start.activeDeviceId)) throw new EngineError('SERVER', 'bad recovery start');
      activeDeviceId = start.activeDeviceId;
      const pkcs8 = await rc.openRecoveryBlob(keys.wrapKey, uuidToBytes(start.userId), unb64(start.blob));
      try {
        rk = await rc.importRecoveryKey(pkcs8);
      } finally {
        pkcs8.fill(0);
      }
    } catch (e) {
      if (e instanceof CryptoError) throw new EngineError('RECOVERY_NOT_FOUND'); // the blob does not open: same answer as an unknown code
      throw this.restoreError(e, 'RECOVERY_NOT_FOUND');
    } finally {
      keys.wrapKey.fill(0);
    }
    const spk = r.spks[0]!;
    const link = await rc.buildRecoveryLink(rk, {
      userId: uuidToBytes(start.userId),
      oldDeviceId: uuidToBytes(activeDeviceId),
      newDeviceId: uuidToBytes(r.deviceId),
      ikNew: r.identityPub,
      ts: this.now(),
      origin: this.o.origin,
      nonce: unb64(start.nonce),
    });
    try {
      const resp = await this.sendRestore(r, () =>
        api.recoveryComplete({
          locator,
          nonce: start.nonce,
          link: b64(link.link),
          linkSig: b64(link.linkSig),
          recoverySig: b64(link.recoverySig),
          deviceId: r.deviceId,
          identityPub: b64(r.identityPub),
          spk: { keyId: spk.keyId, pub: b64(spk.pub), sig: b64(spk.sig) },
        }),
      );
      if (resp.userId !== start.userId || resp.deviceId !== r.deviceId) throw new EngineError('AUTH', 'server returned a different account');
      await this.persistRestored(r, resp);
    } catch (e) {
      throw this.restoreError(e, 'RECOVERY_NOT_FOUND');
    }
  }

  /** New device + the operator's one-time restore link (`/r#token`). 404 = unknown, used or expired. */
  async restoreWithLink(api: ApiClient, token: string): Promise<void> {
    let raw: Bytes;
    try {
      raw = unb64(token.trim());
    } catch {
      throw new EngineError('RECOVERY_NOT_FOUND');
    }
    if (raw.length !== 32) throw new EngineError('RECOVERY_NOT_FOUND');
    const r = await this.prepareRestore();
    if (await this.finishIfLanded(api, r)) return;
    const spk = r.spks[0]!;
    try {
      const resp = await this.sendRestore(r, () =>
        api.restoreComplete({ token: b64(raw), deviceId: r.deviceId, identityPub: b64(r.identityPub), spk: { keyId: spk.keyId, pub: b64(spk.pub), sig: b64(spk.sig) } }),
      );
      if (resp.deviceId !== r.deviceId) throw new EngineError('AUTH', 'server returned a different device');
      await this.persistRestored(r, resp);
    } catch (e) {
      throw this.restoreError(e, 'RECOVERY_NOT_FOUND');
    }
  }

  // ---- QR move, NEW device (docs/PROTOCOL.md section 16) ---------------------------------------------------------------

  /** Unregistered keys that belong to a restore (code or link) which is not finished: a move must neither adopt nor discard them. */
  get restoreUnfinished(): boolean {
    return !!this.rec && !this.rec.registered && !!(this.rec.restoreSent || this.rec.restorePending);
  }

  /** The server committed the move: log in with the keys made for it and become a registered device (`restorePending`, like a restore). The commit already published the prekey. */
  async finishMove(api: ApiClient): Promise<void> {
    const r = this.need();
    if (r.registered) throw new EngineError('ALREADY_REGISTERED');
    const me = await this.login(api);
    const info = await api.me();
    await this.persistRestored(r, { userId: me.userId, role: info.role });
  }

  /** Drops the keys of a device that never became registered (a cancelled or failed move): nothing of them stays behind. */
  async discardKeys(): Promise<void> {
    if (!this.rec) return;
    if (this.rec.registered) throw new EngineError('ALREADY_REGISTERED');
    if (this.rec.restoreSent) return; // a restore request of these keys may have LANDED: the server knows this device, its keys must stay
    await this.store.apply([del('meta', 'device')]);
    this.rec = undefined;
    this.ik = undefined;
    this.fp = undefined;
    this.ldkKey = undefined;
    this.ldkHkdf = undefined;
    this.recKeys.clear();
    this.wipeHeld();
  }

  /** Silent challenge-response login: signs "auth-v1"||origin||nonce with IK. Sets the session cookie. */
  async login(api: ApiClient): Promise<{ userId: string; deviceId: string }> {
    const r = this.need();
    try {
      const ch = await api.challenge(r.deviceId);
      const sig = await sign(this.ik!.privateKey, concat(ascii('auth-v1'), ascii(this.o.origin), unb64(ch.nonce)));
      const res = await api.login(r.deviceId, ch.nonce, b64(sig));
      if (r.userId && res.userId !== r.userId) throw new EngineError('AUTH', 'server returned a different account');
      return res;
    } catch (e) {
      if (e instanceof EngineError) throw e;
      if (e instanceof ApiError) throw e.isNetwork ? new EngineError('OFFLINE') : new EngineError('AUTH', `login failed (${e.code})`, { code: e.code });
      throw e;
    }
  }

  // ---- signed prekey rotation ----------------------------------------------------------------

  /** Rotation policy hook: rotates when the newest prekey is older than the policy; prunes retired private keys. */
  async rotateSpkIfDue(api: ApiClient): Promise<boolean> {
    const r = this.need();
    const pol = this.spkPolicy;
    const now = this.now();
    let changed = false;
    // retry an unpublished one first
    for (const s of r.spks) if (!s.published) changed = (await this.publishSpk(api, s)) || changed;
    const newest = r.spks.reduce((a, b) => (b.keyId > a.keyId ? b : a));
    let rotated = false;
    if (newest.published && now - newest.createdAt >= pol.rotateAfterMs) {
      await this.rotateSpk(api);
      rotated = true;
    }
    const keep = r.spks.filter((s) => s.retiredAt === undefined || now - s.retiredAt < pol.retainRetiredMs);
    if (keep.length !== r.spks.length) {
      r.spks = keep;
      await this.persist();
      changed = true;
    }
    return rotated || changed;
  }

  /** Create SPK n+1, persist, publish. The previous newest is retired (kept 30 days to open in-flight SKDs). */
  async rotateSpk(api: ApiClient): Promise<SpkRecord> {
    const r = this.need();
    const keyId = r.spks.reduce((m, s) => (s.keyId > m ? s.keyId : m), 0) + 1;
    const spk = await createSignedPrekey(this.ik!, uuidToBytes(r.deviceId), keyId, false);
    const rec: SpkRecord = { keyId, privateKey: spk.privateKey, pub: spk.publicRaw, sig: spk.signature, createdAt: this.now(), published: false };
    r.spks.push(rec);
    await this.persist();
    await this.publishSpk(api, rec);
    return rec;
  }

  private async publishSpk(api: ApiClient, s: SpkRecord): Promise<boolean> {
    const wire: WireSpk = { keyId: s.keyId, pub: b64(s.pub), sig: b64(s.sig) };
    try {
      await api.putPrekey(wire);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) return false; // retried on the next policy run
    }
    s.published = true;
    const r = this.need();
    for (const o of r.spks) if (o.keyId < s.keyId && o.retiredAt === undefined) o.retiredAt = this.now();
    await this.persist();
    return true;
  }

  // ---- LDK / app-lock ------------------------------------------------------------------------

  /** Seal a secret for a record label (AAD-bound, so blobs cannot be swapped between records). */
  async seal(label: string, plain: Uint8Array): Promise<Bytes> {
    const k = this.ldk();
    const nonce = randomBytes(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aadRec(label) }, k, plain as BufferSource));
    return concat(new Uint8Array([1]), nonce, ct);
  }

  async open(label: string, blob: Uint8Array): Promise<Bytes> {
    const k = this.ldk();
    if (blob.length < 1 + 12 + 16 || blob[0] !== 1) throw new CryptoError('MALFORMED', 'sealed record');
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: aadRec(label) }, k, blob.slice(13)));
    } catch {
      throw new CryptoError('AUTH_FAILED');
    }
  }

  private async setLdk(raw: Uint8Array): Promise<void> {
    this.ldkKey = await importLdk(raw);
    this.ldkHkdf = await crypto.subtle.importKey('raw', raw as BufferSource, 'HKDF', false, ['deriveKey']);
    this.recKeys.clear();
  }

  private async recKey(table: string): Promise<CryptoKey> {
    if (!this.ldkHkdf) throw new EngineError('LOCKED');
    let k = this.recKeys.get(table);
    if (!k) {
      k = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: ascii('store-v1:' + table) }, this.ldkHkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      this.recKeys.set(table, k);
    }
    return k;
  }

  /** Per-record field encryption for the store boundary: HKDF(LDK, table) subkey, random nonce, AAD = table + primary key. */
  async sealRecord(table: string, pk: string, plain: Uint8Array): Promise<Bytes> {
    const k = await this.recKey(table);
    const nonce = randomBytes(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: ascii(`${table}\u0000${pk}`) }, k, plain as BufferSource));
    return concat(new Uint8Array([1]), nonce, ct);
  }

  async openRecord(table: string, pk: string, blob: Uint8Array): Promise<Bytes> {
    const k = await this.recKey(table);
    if (blob.length < 29 || blob[0] !== 1) throw new CryptoError('MALFORMED', 'sealed field');
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: ascii(`${table}\u0000${pk}`) }, k, blob.slice(13)));
    } catch {
      throw new CryptoError('AUTH_FAILED');
    }
  }

  get unlocked(): boolean {
    return !!this.ldkKey;
  }

  private ldk(): CryptoKey {
    if (!this.ldkKey) throw new EngineError('LOCKED');
    return this.ldkKey;
  }

  private iterationsFor(kind: LockKind): number {
    return kind === 'pin' ? (this.o.pinIterations ?? this.o.lockIterations ?? PIN_PBKDF2_ITERATIONS) : (this.o.lockIterations ?? PBKDF2_ITERATIONS);
  }

  private checkSecret(secret: string, kind: LockKind): void {
    if (kind !== 'passphrase' && kind !== 'pin') throw new EngineError('BAD_ARGUMENT', 'lock kind');
    if (kind === 'pin') {
      const p = pinProblem(secret);
      if (p) throw new EngineError('BAD_ARGUMENT', p === 'trivial' ? 'PIN too easy to guess' : `PIN must be ${PIN_LEN} digits`, { reason: p });
    } else {
      const p = passphraseProblem(secret);
      if (p) throw new EngineError('BAD_ARGUMENT', p === 'short' ? `passphrase must have at least ${PASS_MIN_LEN} characters` : 'passphrase too easy to guess', { reason: `pass-${p}` });
    }
  }

  /** Enable the lock (passphrase or 6-digit PIN): the device-key-wrapped copy of the LDK is removed. Takes effect fully after lock()/restart. */
  async enableAppLock(secret: string, opts: { kind?: LockKind } = {}): Promise<void> {
    const kind = opts.kind ?? 'passphrase';
    this.checkSecret(secret, kind);
    const r = this.need();
    const raw = await this.exportLdkRaw();
    try {
      r.ldkLock = await wrapLdk(secret, raw, { iterations: this.iterationsFor(kind) });
    } finally {
      raw.fill(0);
    }
    r.lockKind = kind;
    delete r.ldkWrapped;
    delete r.ldkPasskey; // a stale one from an earlier lock wraps an LDK that may no longer be the lock's
    await this.persist();
    await this.writeLock({ ...ZERO_LOCK_STATE });
  }

  /** Checks the current secret through the throttle (used before Change / Switch / Turn off ask for anything new). */
  async verifyAppLock(secret: string): Promise<void> {
    (await this.verify(secret)).fill(0);
  }

  /** Verifies the CURRENT secret (through the throttle), then rewraps under the new one; `ldkLock` and `lockKind` land in ONE persist(). */
  async changeAppLock(oldSecret: string, newSecret: string, kind: LockKind): Promise<void> {
    this.checkSecret(newSecret, kind);
    const r = this.need();
    if (!r.ldkLock) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    const raw = await this.verify(oldSecret);
    try {
      r.ldkLock = await wrapLdk(newSecret, raw, { iterations: this.iterationsFor(kind) });
    } finally {
      raw.fill(0);
    }
    r.lockKind = kind;
    await this.persist();
  }

  async disableAppLock(secret: string): Promise<void> {
    const r = this.need();
    if (!r.ldkLock) return;
    const raw = await this.verify(secret);
    const nonce = randomBytes(12);
    r.ldkWrapped = concat(nonce, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: AAD_DEV }, r.deviceKey, raw)));
    raw.fill(0);
    delete r.ldkLock;
    delete r.lockKind;
    delete r.ldkPasskey;
    this.wipeHeld();
    await this.persist();
    await this.writeLock({ ...ZERO_LOCK_STATE });
  }

  /** Forget the in-memory LDK. Requires app-lock to be enabled (otherwise it would be unrecoverable by the user). */
  lock(): void {
    if (!this.appLockEnabled) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    this.wipeHeld(); // a begun passkey enrolment must not keep the raw LDK while locked
    this.ldkKey = undefined;
    this.ldkHkdf = undefined;
    this.recKeys.clear();
  }

  async unlock(secret: string): Promise<void> {
    const r = this.need();
    if (!r.ldkLock) return;
    const raw = await this.verify(secret);
    await this.setLdk(raw);
    raw.fill(0);
  }

  // ---- passkey (WebAuthn PRF) ------------------------------------------------------------------

  private webauthn(): WebAuthnApi {
    const api = this.o.webauthn ?? browserWebAuthn();
    if (!api || !currentRpId()) throw new EngineError('PASSKEY_UNSUPPORTED');
    return api;
  }

  private wipeHeld(): void {
    if (!this.held) return;
    clearTimeout(this.held.timer);
    this.held.ldk.fill(0);
    this.held = undefined;
  }

  passkeyProbeReason(): string {
    return probeReason();
  }

  async passkeySupport(): Promise<'yes' | 'no' | 'unknown'> {
    if (this.rec?.ldkPasskey && this.rec.ldkPasskey.rpId !== currentRpId()) return 'no'; // an enrolled passkey of another origin: remove it first
    return probeSupport(this.o.webauthn ?? browserWebAuthn());
  }

  /** Step 1: checks the lock secret through the wrong-attempt throttle, then holds the raw LDK for at most PASSKEY_HOLD_MS. */
  async beginPasskeyEnroll(secret: string): Promise<void> {
    this.wipeHeld();
    const r = this.need();
    if (!r.ldkLock) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    if (this.lockKind === 'pin') throw new EngineError('BAD_ARGUMENT', 'a passkey needs a passphrase lock, not a PIN', { reason: 'needs-passphrase' });
    this.webauthn();
    if (r.ldkPasskey && r.ldkPasskey.rpId !== currentRpId()) throw new EngineError('PASSKEY_UNSUPPORTED', 'passkey belongs to another origin; remove it first');
    const ldk = await this.verify(secret);
    this.wipeHeld(); // a concurrent begin must not leak the earlier copy
    this.held = { ldk, timer: setTimeout(() => this.wipeHeld(), PASSKEY_HOLD_MS) };
  }

  /** Step 2: MUST run straight from a user tap (WebAuthn needs the activation). Creates the passkey, wraps the held LDK, persists. Replaces an existing passkey. */
  async finishPasskeyEnroll(): Promise<void> {
    const h = this.held;
    if (!h) throw new EngineError('BAD_ARGUMENT', 'passkey enrolment not started or expired');
    if (this.enrolling) throw new EngineError('BAD_ARGUMENT', 'passkey enrolment already running');
    if (!this.ldkKey) throw new EngineError('LOCKED', 'app is locked');
    this.enrolling = true;
    let keep = false;
    try {
      const api = this.webauthn();
      const r = this.need();
      if (!r.ldkLock) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
      const rpId = currentRpId();
      const salt = randomBytes(32);
      const c = await createPrf(api, 'Chat', rpId, salt);
      if (this.held !== h || !r.ldkLock) {
        await forget(rpId, c.credId); // the hold expired during the prompt: the zeroed key must never be wrapped
        throw new EngineError('BAD_ARGUMENT', 'passkey enrolment expired');
      }
      const old = r.ldkPasskey;
      try {
        const blob = await wrapLdkPrf(c.prf, h.ldk, { credId: c.credId, rpId, salt });
        r.ldkPasskey = { v: 1, credId: c.credId, rpId, salt, blob, backedUp: c.backedUp, createdAt: this.now() };
        await this.persist();
      } catch (e) {
        if (old) r.ldkPasskey = old;
        else delete r.ldkPasskey;
        throw e;
      } finally {
        c.prf.fill(0);
      }
      if (old) await forget(old.rpId, old.credId);
    } catch (e) {
      keep = e instanceof EngineError && e.code === 'PASSKEY_CANCELLED' && this.held === h; // a dismissed prompt may be retried within the window
      throw e instanceof EngineError ? e : new EngineError('PASSKEY_FAILED');
    } finally {
      this.enrolling = false;
      if (!keep && this.held === h) this.wipeHeld();
    }
  }

  /** Unlocks with the passkey. No secret; not counted in (and not blocked by) the wrong-attempt throttle; success resets the counter. */
  async unlockWithPasskey(): Promise<void> {
    const r = this.need();
    const p = r.ldkPasskey;
    if (!r.ldkLock || !p) throw new EngineError('BAD_ARGUMENT', 'no passkey');
    if (p.rpId !== currentRpId()) throw new EngineError('PASSKEY_UNSUPPORTED', 'passkey belongs to another origin');
    const prf = await getPrf(this.webauthn(), p.credId, p.salt);
    let ldk: Bytes;
    try {
      ldk = await unwrapLdkPrf(prf, p);
    } catch {
      throw new EngineError('PASSKEY_FAILED', 'passkey did not decrypt');
    } finally {
      prf.fill(0);
    }
    try {
      await this.setLdk(ldk);
    } finally {
      ldk.fill(0);
    }
    await this.serial(async () => {
      const st = await this.readLock();
      await this.writeLock({ ...st, failures: 0, nextAllowedAt: 0 });
    });
  }

  /** Removes the passkey wrap. Needs the unlocked state (no secret). */
  async removePasskey(): Promise<void> {
    const r = this.need();
    if (!this.ldkKey) throw new EngineError('LOCKED');
    const p = r.ldkPasskey;
    if (!p) return;
    delete r.ldkPasskey;
    await this.persist();
    await forget(p.rpId, p.credId);
  }

  // ---- wrong-attempt throttle ------------------------------------------------------------------

  private async readLock(): Promise<LockState> {
    const idb = parseLockState(await this.store.getMeta<unknown>('lockState'));
    let ls: LockState | undefined;
    try {
      const raw = this.mirror?.get();
      if (raw) ls = parseLockState(JSON.parse(raw));
    } catch {
      /* unreadable copy = no copy */
    }
    return mergeLockStates(idb, ls);
  }

  private async writeLock(s: LockState): Promise<void> {
    await this.store.apply([put('meta', { key: 'lockState', value: s })]);
    try {
      this.mirror?.set(JSON.stringify(s));
    } catch {
      /* the IndexedDB copy stands */
    }
  }

  async lockStatus(): Promise<LockStatus> {
    const st = await this.readLock();
    return { enabled: this.appLockEnabled, kind: this.lockKind ?? 'passphrase', failures: st.failures, nextAllowedAt: st.nextAllowedAt, eraseAfter10: st.eraseAfter10, passkey: this.passkeyUsable() };
  }

  /** "Erase this device after 10 wrong attempts" (off by default). */
  async setEraseAfterFailures(on: boolean): Promise<void> {
    if (!this.appLockEnabled) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    await this.serial(async () => this.writeLock({ ...(await this.readLock()), eraseAfter10: on }));
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const p = this.lockChain.then(f, f);
    this.lockChain = p.catch(() => undefined);
    return p;
  }

  /**
   * One guarded attempt at the lock secret. Refused (no KDF) while throttled; otherwise the counter is persisted BEFORE the
   * key derivation, so killing the tab mid-attempt still counts it. Success resets the counter.
   */
  private verify(secret: string): Promise<Bytes> {
    return this.serial(async () => {
      const r = this.need();
      if (!r.ldkLock) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
      const st = await this.readLock();
      const now = Math.max(this.now(), st.lastAttemptAt); // a clock set backwards never shortens the wait
      if (now < st.nextAllowedAt) throw new EngineError('LOCK_THROTTLED', 'too many attempts', { until: st.nextAllowedAt, failures: st.failures });
      const failures = st.failures + 1;
      const delay = delayAfter(failures);
      const counted: LockState = { ...st, failures, lastAttemptAt: now, nextAllowedAt: delay > 0 ? Math.max(st.nextAllowedAt, now + delay) : st.nextAllowedAt };
      await this.writeLock(counted);
      let raw: Bytes;
      try {
        raw = await this.unwrap(secret, r.ldkLock);
      } catch (e) {
        if (e instanceof EngineError && e.code === 'WRONG_PASSPHRASE') {
          throw new EngineError('WRONG_PASSPHRASE', 'wrong secret', { failures, nextAllowedAt: counted.nextAllowedAt, erase: counted.eraseAfter10 && failures >= ERASE_AFTER });
        }
        throw e;
      }
      await this.writeLock({ ...counted, failures: 0, nextAllowedAt: 0 });
      return raw;
    });
  }

  private async unwrap(secret: string, blob: Uint8Array): Promise<Bytes> {
    try {
      return await (this.o.kdf ?? unwrapLdk)(secret, blob, { minIterations: this.o.minIterations ?? PBKDF2_ITERATIONS });
    } catch (e) {
      if (e instanceof CryptoError && (e.code === 'AUTH_FAILED' || e.code === 'MALFORMED')) throw new EngineError('WRONG_PASSPHRASE');
      throw e;
    }
  }

  /** The LDK is non-extractable once imported; for lock changes we re-derive it from the device-wrapped copy or the lock blob. */
  private async exportLdkRaw(): Promise<Bytes> {
    const r = this.need();
    if (!r.ldkWrapped) throw new EngineError('BAD_ARGUMENT', 'LDK only available while unlocked without app-lock');
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.ldkWrapped.slice(0, 12), additionalData: AAD_DEV }, r.deviceKey, r.ldkWrapped.slice(12)));
  }

  deviceUuidFromBytes(b: Uint8Array): string {
    return bytesToUuid(b);
  }
}

function importLdk(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
