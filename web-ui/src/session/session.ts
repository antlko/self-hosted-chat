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
  CryptoError,
  createSignedPrekey,
  fingerprint,
  generateIdentity,
  randomBytes,
  sign,
  unwrapLdk,
  wrapLdk,
} from '../crypto';
import type { ApiClient } from '../api/http';
import type { WireSpk } from '../api/types';
import { ApiError, EngineError } from '../engine/errors';
import { ascii, b64, bytesToUuid, concat, hex, newUuid, unb64, uuidToBytes } from '../engine/util';
import { type LocalStore, put } from '../store/types';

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
  spkPolicy?: Partial<SpkPolicy>;
  /** The exact `Origin` the server sees; signed into the login challenge. */
  origin: string;
}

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

  private constructor(
    private readonly store: LocalStore,
    private readonly o: SessionOptions,
  ) {
    this.spkPolicy = { ...DEFAULT_SPK_POLICY, ...o.spkPolicy };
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
    this.rec = r;
    const locked = !this.ldkKey;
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

  /** Enable the passphrase lock: the device-key-wrapped copy of the LDK is removed. Takes effect fully after lock()/restart. */
  async enableAppLock(passphrase: string): Promise<void> {
    const r = this.need();
    const raw = await this.exportLdkRaw();
    try {
      r.ldkLock = await wrapLdk(passphrase, raw, { iterations: this.o.lockIterations ?? PBKDF2_ITERATIONS });
    } finally {
      raw.fill(0);
    }
    delete r.ldkWrapped;
    await this.persist();
  }

  async disableAppLock(passphrase: string): Promise<void> {
    const r = this.need();
    if (!r.ldkLock) return;
    const raw = await this.unwrap(passphrase, r.ldkLock);
    const nonce = randomBytes(12);
    r.ldkWrapped = concat(nonce, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: AAD_DEV }, r.deviceKey, raw)));
    raw.fill(0);
    delete r.ldkLock;
    await this.persist();
  }

  /** Forget the in-memory LDK. Requires app-lock to be enabled (otherwise it would be unrecoverable by the user). */
  lock(): void {
    if (!this.appLockEnabled) throw new EngineError('BAD_ARGUMENT', 'app-lock is not enabled');
    this.ldkKey = undefined;
    this.ldkHkdf = undefined;
    this.recKeys.clear();
  }

  async unlock(passphrase: string): Promise<void> {
    const r = this.need();
    if (!r.ldkLock) return;
    const raw = await this.unwrap(passphrase, r.ldkLock);
    await this.setLdk(raw);
    raw.fill(0);
  }

  private async unwrap(passphrase: string, blob: Uint8Array): Promise<Bytes> {
    try {
      return await unwrapLdk(passphrase, blob, { minIterations: this.o.minIterations ?? PBKDF2_ITERATIONS });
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
