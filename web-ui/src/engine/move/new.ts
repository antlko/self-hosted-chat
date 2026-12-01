/**
 * QR move, NEW device (docs/PROTOCOL.md section 16, docs/CLIENT-ENGINE.md). Lazy chunk.
 *
 * Fresh keys and the rendezvous secrets are PERSISTED before anything is sent (`meta` record `move`, the ephemeral private key as a
 * non-extractable CryptoKey, the move token sealed with the device's local key), so a reload resumes. The answer is published ONLY after
 * the user tapped "the codes match" here. The device logs in, fetches and applies the package ONLY after the server reports `committed`
 * and only if that tap happened. The package is untrusted input (see package.ts). Any cancel, mismatch, expiry or error deletes the
 * rendezvous and wipes the unfinished keys.
 */
import { type Bytes, randomBytes } from '../../crypto/bytes';
import { sha256 } from '../../crypto/primitives';
import { type MoveKeys, deriveMoveKeys, encodeQr, generateEphemeral, openPackage, sealAnswer } from '../../crypto/move';
import { del, put } from '../../store/types';
import { sleep } from '../util';
import { ApiError, EngineError } from '../errors';
import { b64, unb64, uuidToBytes } from '../util';
import { POLL_SLOW_MS, Watchers, pollMs, reasonOf } from './common';
import { type MovePackage, applyPackage, parsePackage } from './package';
import type { MoveFailure, MoveHost, MoveIn, MoveInState } from './types';

/** The persisted rendezvous state of a move in progress. */
interface MoveRec {
  v: 1;
  rid: Bytes;
  /** moveToken sealed with the device's local key (Session.seal) */
  token: Bytes;
  ePriv: CryptoKey;
  ePub: Bytes;
  expiresAt: number;
  /** the user tapped "the codes match" on this phone */
  confirmed: boolean;
}
const META = 'move';
/** Joined but the package is not applied yet: `sealed` = the opened container sealed with the device's local key (absent when it was lost). Deleted on accept / decline. */
const IMPORT = 'moveImport';
interface ImportRec {
  sealed?: Bytes;
}

/** Resumes an unfinished move if one is persisted, otherwise starts a new one. */
export async function openMoveIn(h: MoveHost): Promise<MoveIn> {
  const joined = h.session.state !== 'unregistered';
  if (joined && (await h.ctx.o.store.getMeta(IMPORT)) === undefined) throw new EngineError('ALREADY_REGISTERED');
  if (!(await h.lock())) throw new EngineError('PASSIVE_TAB', 'another tab is moving this device');
  try {
    await h.session.refresh(); // another tab may have created the keys of this move since this one was opened
    return await openLocked(h, joined);
  } catch (e) {
    h.release();
    throw e;
  }
}

async function openLocked(h: MoveHost, joined: boolean): Promise<MoveIn> {
  const c = new In(h);
  if (joined) {
    await c.resumeImport(); // joined, the package not applied yet (a reload between the login and "Continue")
    return c;
  }
  const rec = h.session.hasKeys ? await h.ctx.o.store.getMeta<MoveRec>(META) : undefined;
  await (rec && rec.v === 1 ? c.resume(rec) : c.begin());
  return c;
}

/** True when an unfinished move is persisted (the first screen then shows it instead of the sign-in choices). */
export async function movePending(h: MoveHost): Promise<boolean> {
  return h.session.state === 'unregistered' && h.session.hasKeys && (await h.ctx.o.store.getMeta<MoveRec>(META)) !== undefined;
}

class In implements MoveIn {
  state: MoveInState = { phase: 'starting' };
  private readonly w = new Watchers<MoveInState>();
  private rec!: MoveRec;
  private ridB64 = '';
  private token: Bytes | undefined;
  private keys: MoveKeys | undefined;
  private pkg: MovePackage | null = null;
  private timer: unknown;
  private busy = false;
  private ended = false;
  private answerSent = false;

  constructor(private readonly h: MoveHost) {}

  onChange(fn: (s: MoveInState) => void): () => void {
    return this.w.on(fn);
  }
  private set(s: MoveInState): void {
    this.state = s;
    this.w.emit(s);
  }
  private get api() {
    return this.h.ctx.api;
  }
  private get store() {
    return this.h.ctx.o.store;
  }
  private auth(): Record<string, string> {
    return { Authorization: `Move ${b64(this.token!)}` };
  }

  // ---- start / resume ------------------------------------------------------------------------------------

  async begin(): Promise<void> {
    const { session, ctx } = this.h;
    if (session.restoreUnfinished) {
      // keys of a restore that may have landed: never adopt, never discard them
      this.ended = true;
      this.h.release();
      this.set({ phase: 'failed', reason: 'restore-pending' });
      return;
    }
    await session.createKeys();
    const rid = randomBytes(16);
    const token = randomBytes(32);
    const e = await generateEphemeral();
    this.rec = { v: 1, rid, token: await session.seal(META, token), ePriv: e.privateKey, ePub: e.publicRaw, expiresAt: ctx.now() + 10 * 60_000, confirmed: false };
    this.token = token;
    this.ridB64 = b64(rid);
    await this.store.apply([put('meta', { key: META, value: this.rec })]); // before anything is sent
    try {
      const r = await this.api.request<{ expiresAt: string }>('POST', '/api/move', { body: { rid: this.ridB64, tokenHash: b64(await sha256(token)) } });
      const at = Date.parse(r.expiresAt);
      if (Number.isFinite(at)) this.rec = { ...this.rec, expiresAt: at };
    } catch (e2) {
      await this.wipe();
      this.set({ phase: 'failed', reason: reasonOf(e2) ?? 'failed' });
      return;
    }
    await this.store.apply([put('meta', { key: META, value: this.rec })]);
    this.showQr();
    this.schedule(pollMs(this.h.ctx.o));
  }

  async resume(rec: MoveRec): Promise<void> {
    this.rec = rec;
    this.ridB64 = b64(rec.rid);
    try {
      this.token = await this.h.session.open(META, rec.token);
    } catch {
      await this.wipe();
      this.set({ phase: 'failed', reason: 'failed' });
      return;
    }
    this.answerSent = false;
    if (rec.confirmed) this.set({ phase: 'waiting' });
    else this.showQr();
    await this.tick();
  }

  private showQr(): void {
    this.set({ phase: 'qr', qr: encodeQr(this.h.origin, this.rec.rid, this.rec.ePub), expiresAt: this.rec.expiresAt });
  }

  // ---- polling -------------------------------------------------------------------------------------------

  private stopTimer(): void {
    this.h.ctx.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }
  private schedule(ms: number): void {
    this.stopTimer();
    if (this.ended || this.state.phase === 'failed' || this.state.phase === 'done' || this.state.phase === 'confirm') return;
    this.timer = this.h.ctx.timers.setTimeout(() => void this.tick(), ms);
  }

  dispose(): void {
    this.stopTimer();
    this.ended = true;
    this.h.release();
  }

  private async tick(): Promise<void> {
    if (this.busy || this.ended) return;
    this.busy = true;
    let next = pollMs(this.h.ctx.o);
    try {
      if (this.h.ctx.now() > this.rec.expiresAt + 15_000 && this.state.phase !== 'finishing') return void (await this.end('expired'));
      let r: { state: string; eOld?: string };
      try {
        r = await this.api.request('GET', `/api/move/${this.ridB64}`, { headers: this.auth() });
      } catch (e) {
        const why = reasonOf(e);
        if (why === 'expired' && this.state.phase !== 'finishing') return void (await this.end('expired')); // gone, expired or cancelled on the old phone
        if (why === 'throttled') next = POLL_SLOW_MS;
        return;
      }
      if (r.state === 'offered' || r.state === 'answered' || r.state === 'committed') await this.onEOld(r.eOld);
      if (this.ended) return;
      if (r.state === 'answered' && this.state.phase === 'compare') this.set({ phase: 'waiting', sas: this.state.sas });
      if (r.state === 'committed') await this.finish();
    } finally {
      this.busy = false;
      this.schedule(next);
    }
  }

  /** The old phone's ephemeral public key: derive the keys and show the six digits (the same number the old phone shows). */
  private async onEOld(eOld: string | undefined): Promise<void> {
    if (this.keys || typeof eOld !== 'string') return;
    try {
      this.keys = await deriveMoveKeys(this.rec.ePriv, unb64(eOld), this.rec.rid);
    } catch {
      return void (await this.end('refused')); // not a point on the curve: never continue
    }
    if (this.rec.confirmed) {
      await this.sendAnswer(); // a reload after the tap: the tap is persisted
      return;
    }
    if (this.state.phase === 'qr') this.set({ phase: 'compare', sas: this.keys.sas });
  }

  // ---- the user's tap ------------------------------------------------------------------------------------

  private tapped = false;
  async confirm(): Promise<void> {
    if (this.state.phase !== 'compare' || !this.keys || this.tapped) return; // a double tap is one tap
    this.tapped = true;
    this.rec = { ...this.rec, confirmed: true };
    await this.store.apply([put('meta', { key: META, value: this.rec })]); // the tap is durable BEFORE the answer leaves
    this.set({ phase: 'waiting', sas: this.state.sas });
    await this.sendAnswer();
  }

  private async sendAnswer(): Promise<void> {
    if (this.answerSent || !this.rec.confirmed || !this.keys) return;
    const s = this.h.session;
    const spk = s.spks[0]!;
    const blob = await sealAnswer(this.keys.kAns, this.rec.rid, { deviceId: uuidToBytes(s.deviceId), identityPub: s.identityPub, spkKeyId: spk.keyId, spkPub: spk.pub, spkSig: spk.sig });
    try {
      await this.api.request('POST', `/api/move/${this.ridB64}/answer`, { headers: this.auth(), body: { answer: b64(blob) } });
      this.answerSent = true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) this.answerSent = true; // already answered (a retry after a lost reply)
      else if (!(e instanceof ApiError) || !e.isNetwork) await this.end(reasonOf(e) ?? 'failed');
      // offline: the next poll sends it again (the tap is persisted)
    }
  }

  // ---- committed -------------------------------------------------------------------------------------------------

  /** The single package read: only a 404 means "gone"; 429, 5xx and network errors are retried (bounded), the server consumes the package only on a 200. */
  private async readPackage(): Promise<Bytes | null> {
    const base = pollMs(this.h.ctx.o);
    for (let attempt = 0; attempt < 8; attempt++) {
      if (this.ended) return null;
      try {
        const r = await this.api.request<{ package: string }>('GET', `/api/move/${this.ridB64}/package`, { headers: this.auth() });
        return unb64(r.package);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        if (!(e instanceof ApiError)) return null;
        await sleep(e.status === 429 ? Math.round(base * 0.9) : Math.min(base * 2, Math.round(base * 0.5 * (attempt + 1))), this.h.ctx.timers);
      }
    }
    return null;
  }

  private async finish(): Promise<void> {
    if (!this.rec.confirmed || !this.keys) return void (await this.end('refused')); // a commit nobody here agreed to: never log in
    if (this.state.phase !== 'finishing') this.set({ phase: 'finishing' });
    const s = this.h.session;
    if (s.state === 'unregistered') {
      try {
        await s.finishMove(this.api);
      } catch (e) {
        if ((e instanceof EngineError && e.code === 'OFFLINE') || (e instanceof ApiError && e.isNetwork)) return; // retried on the next poll
        if (e instanceof EngineError && e.code === 'ALREADY_REGISTERED') {
          // another tab finished this move: nothing to erase here
          this.ended = true;
          this.stopTimer();
          return void this.set({ phase: 'failed', reason: 'failed' });
        }
        return void (await this.end('refused'));
      }
      // registered now: the rendezvous record goes, a marker says "the package is not applied yet" until the user decides
      await this.store.apply([del('meta', META), put('meta', { key: IMPORT, value: {} satisfies ImportRec })]);
    }
    await sleep(Math.round(pollMs(this.h.ctx.o) * 0.6), this.h.ctx.timers); // do not trip the per-rid limiter right after the state poll
    const blob = await this.readPackage();
    this.pkg = null;
    let container: Bytes | undefined;
    if (blob) {
      try {
        container = await openPackage(this.keys.kPkg, this.rec.rid, blob);
        this.pkg = await parsePackage(container, { userId: s.userId, deviceId: s.deviceId, identityPub: s.identityPub });
      } catch {
        this.pkg = null;
      }
    }
    if (this.pkg && container) await this.store.apply([put('meta', { key: IMPORT, value: { sealed: await s.seal(IMPORT, container) } satisfies ImportRec })]);
    this.keys = undefined;
    this.stopTimer();
    this.set({ phase: 'confirm', ...(this.pkg?.profile ? { name: this.pkg.profile.name } : {}), fingerprint: s.fingerprintHex });
  }

  /** After a reload between the login and "Continue": show the same step again from the sealed package (or without state when there is none). */
  async resumeImport(): Promise<void> {
    const s = this.h.session;
    const rec = await this.store.getMeta<ImportRec>(IMPORT);
    this.resumed = true;
    this.pkg = null;
    if (rec?.sealed) {
      try {
        this.pkg = await parsePackage(await s.open(IMPORT, rec.sealed), { userId: s.userId, deviceId: s.deviceId, identityPub: s.identityPub });
      } catch {
        this.pkg = null;
      }
    }
    this.set({ phase: 'confirm', ...(this.pkg?.profile ? { name: this.pkg.profile.name } : {}), fingerprint: s.fingerprintHex });
  }
  private resumed = false;

  /** "Continue as <name>": import and start. */
  async accept(): Promise<void> {
    if (this.state.phase !== 'confirm') return;
    const { ctx } = this.h;
    if (this.resumed) await this.h.stop(); // the app already started the (empty) engine
    await this.h.adopt();
    const pkg = this.pkg;
    this.pkg = null;
    if (pkg) {
      try {
        await applyPackage(ctx, pkg);
        await ctx.chatsvc.loadState();
        for (const chat of ctx.chats.values()) if (chat.state === 'active') await ctx.keys.ensureSender(chat.chatId); // this device id is new: every chat needs its own sender key
        if (pkg.profile) await this.h.setProfile(pkg.profile).catch(() => undefined); // resets rev/avatarRev: every chat is announced the profile again
      } catch {
        await this.store.apply([del('meta', IMPORT)]).catch(() => undefined);
        this.set({ phase: 'done', imported: false, prefs: {} });
        return;
      }
    }
    await this.store.apply([del('meta', IMPORT)]).catch(() => undefined);
    this.ended = true;
    this.h.release();
    this.set({ phase: 'done', imported: !!pkg, prefs: pkg?.prefs ?? {} });
  }

  // ---- ending ----------------------------------------------------------------------------------------------------

  /** Deletes the rendezvous (best effort), wipes the unfinished keys and the persisted state. Never after the device became registered. */
  private async wipe(): Promise<void> {
    this.stopTimer();
    this.keys = undefined;
    if (this.token && this.ridB64) await this.api.request('DELETE', `/api/move/${this.ridB64}`, { headers: this.auth() }).catch(() => undefined);
    this.token = undefined;
    await this.store.apply([del('meta', META)]).catch(() => undefined);
    if (this.h.session.state === 'unregistered') await this.h.session.discardKeys().catch(() => undefined);
  }

  private async end(reason: MoveFailure): Promise<void> {
    if (this.ended || this.state.phase === 'failed' || this.state.phase === 'done') return;
    this.ended = true;
    this.h.release();
    if (this.h.session.state !== 'unregistered') {
      // already registered (a failure after the login): the app erases the device
      this.stopTimer();
      this.set({ phase: 'failed', reason, erase: true });
      return;
    }
    await this.wipe();
    this.set({ phase: 'failed', reason });
  }

  async cancel(): Promise<'wiped' | 'erase'> {
    if (this.h.session.state !== 'unregistered') {
      await this.store.apply([del('meta', IMPORT)]).catch(() => undefined); // the stored package goes with the decision
      this.dispose();
      return 'erase';
    }
    this.ended = true;
    this.h.release();
    await this.wipe();
    this.set({ phase: 'failed', reason: 'cancelled' });
    return 'wiped';
  }
}
