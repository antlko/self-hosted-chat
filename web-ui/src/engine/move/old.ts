/**
 * QR move, OLD device (docs/PROTOCOL.md section 16, docs/CLIENT-ENGINE.md). Lazy chunk.
 *
 * Order, each step a mandatory rule: preconditions (connected, caught up, outbox empty, lock secret) -> scan -> offer -> the six digits on
 * screen -> the user taps "match" -> wait for the new phone's answer -> `stop()` (the cut point: no frame is processed after it) -> snapshot
 * -> link signed by the OLD identity key -> commit. Nothing is committed without the tap. A failed commit keeps the device intact (the engine
 * restarts); an ambiguous one (no answer) also keeps it: if the server did commit, the next start gets 401 `device_retired` -> "moved".
 */
import { type Bytes, sign, verifySignedPrekey, importEcdsaPublic } from '../../crypto';
import { MAX_PACKAGE_PLAIN, type EphemeralKey, type MoveAnswer, type MoveKeys, buildMoveLinkBytes, decodeQr, deriveMoveKeys, generateEphemeral, moveLinkSigInput, openAnswer, sealPackage } from '../../crypto/move';
import { ctEqual } from '../../crypto/bytes';
import { ApiError, EngineError } from '../errors';
import { b64, unb64, bytesToUuid } from '../util';
import { POLL_SLOW_MS, Watchers, pollMs, reasonOf } from './common';
import { MAX_SKIP } from '../../crypto';
import { type BuildOptions, buildPackage, encodeContainer, readChains, toJson } from './package';
import type { MoveFailure, MoveHost, MoveOut, MoveOutState, MoveReadiness } from './types';

/** Package size attempts: everything, then no photos, then fewer skipped message keys, then none. */
const ATTEMPTS: { avatars: boolean; skipped: number }[] = [
  { avatars: true, skipped: MAX_SKIP },
  { avatars: false, skipped: MAX_SKIP },
  { avatars: false, skipped: 200 },
  { avatars: false, skipped: 0 },
];
const PREF_OK = /^[a-z0-9.-]{1,16}$/;

export function createMoveOut(h: MoveHost): MoveOut {
  return new Out(h);
}

class Out implements MoveOut {
  state: MoveOutState = { phase: 'idle' };
  private readonly w = new Watchers<MoveOutState>();
  private rid: Bytes | undefined;
  private ridB64 = '';
  private own: EphemeralKey | undefined;
  private keys: MoveKeys | undefined;
  private answer: MoveAnswer | undefined;
  private confirmed = false;
  private prefs: Record<string, string> = {};
  private timer: unknown;
  private started = false;
  private polling = false;
  private committing = false;
  private expiresAt = 0;

  constructor(private readonly h: MoveHost) {}

  onChange(fn: (s: MoveOutState) => void): () => void {
    return this.w.on(fn);
  }

  private set(s: MoveOutState): void {
    this.state = s;
    this.w.emit(s);
  }

  private get terminal(): boolean {
    return this.state.phase === 'moved' || this.state.phase === 'failed';
  }

  readiness(): MoveReadiness {
    const c = this.h.ctx;
    return { online: c.online(), caughtUp: c.msgs.allCaughtUp(), outboxEmpty: c.outbox.size === 0, lock: this.h.session.appLockEnabled };
  }

  async start(lockSecret?: string): Promise<void> {
    const r = this.readiness();
    const missing = !r.online ? 'offline' : !r.caughtUp ? 'syncing' : !r.outboxEmpty ? 'outbox' : null;
    if (missing) throw new EngineError('MOVE_FAILED', 'not ready to move', { reason: 'not-ready', missing });
    if (r.lock) {
      if (!lockSecret) throw new EngineError('BAD_ARGUMENT', 'the app lock secret is required');
      await this.h.session.verifyAppLock(lockSecret); // through the wrong-attempt throttle, like the recovery flows
    }
    this.started = true;
  }

  private fail(reason: MoveFailure): never {
    this.stopTimer();
    this.keys = undefined;
    this.own = undefined;
    this.set({ phase: 'failed', reason });
    throw new EngineError('MOVE_FAILED', `move failed (${reason})`, { reason });
  }

  private async del(): Promise<void> {
    if (!this.ridB64) return;
    await this.h.ctx.api.request('DELETE', `/api/move/${this.ridB64}`, { auth: true }).catch(() => undefined);
  }

  async offer(qrText: string): Promise<void> {
    if (!this.started || this.state.phase !== 'idle') throw new EngineError('BAD_ARGUMENT', 'the move has not been started');
    const qr = await decodeQr(qrText);
    // a wrong code is not an attack and not the end: the person scans the right one (nothing was sent, nothing is kept)
    if (!qr || qr.origin !== this.h.origin) throw new EngineError('MOVE_FAILED', 'not the code of a new phone', { reason: 'bad-qr' });
    this.rid = qr.rid;
    this.ridB64 = b64(qr.rid);
    try {
      this.own = await generateEphemeral();
      this.keys = await deriveMoveKeys(this.own.privateKey, qr.ePub, qr.rid);
    } catch {
      this.ridB64 = '';
      throw new EngineError('MOVE_FAILED', 'not the code of a new phone', { reason: 'bad-qr' });
    }
    try {
      await this.h.ctx.api.request('POST', `/api/move/${this.ridB64}/offer`, { auth: true, body: { eOld: b64(this.own!.publicRaw) } });
    } catch (e) {
      this.ridB64 = ''; // the offer is not ours: never delete somebody else's rendezvous
      this.fail(reasonOf(e) ?? 'failed');
    }
    this.expiresAt = this.h.ctx.now() + 10 * 60_000;
    this.set({ phase: 'compare', sas: this.keys!.sas });
    this.schedule(pollMs(this.h.ctx.o));
  }

  async confirm(prefs: Record<string, string> = {}): Promise<void> {
    if (this.state.phase !== 'compare') return;
    this.prefs = Object.fromEntries(Object.entries(prefs).filter(([k, v]) => typeof v === 'string' && PREF_OK.test(v) && k.length <= 24).slice(0, 8));
    this.confirmed = true;
    this.set({ phase: 'waiting', sas: this.state.sas });
    this.stopTimer();
    await this.tick();
  }

  async reject(): Promise<void> {
    if (this.terminal || this.committing) return;
    const had = this.ridB64;
    this.stopTimer();
    this.keys = undefined;
    this.own = undefined;
    this.set({ phase: 'failed', reason: 'cancelled' });
    if (had) await this.del();
  }

  // ---- polling -----------------------------------------------------------------------------------------------

  private stopTimer(): void {
    this.h.ctx.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(ms: number): void {
    this.stopTimer();
    if (this.terminal || this.committing) return;
    this.timer = this.h.ctx.timers.setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    if (this.polling || this.terminal || this.committing || !this.ridB64) return;
    this.polling = true;
    let next = pollMs(this.h.ctx.o);
    try {
      if (this.h.ctx.now() > this.expiresAt) return void this.giveUp('expired');
      let r: { state: string; answer?: string };
      try {
        r = await this.h.ctx.api.request('GET', `/api/move/${this.ridB64}`, { auth: true });
      } catch (e) {
        const why = reasonOf(e);
        if (why === 'expired') return void this.giveUp('expired');
        if (why === 'throttled') next = POLL_SLOW_MS;
        return; // offline or a hiccup: the next poll tries again
      }
      if (this.state.phase === 'failed' || this.state.phase === 'moved') return;
      if (r.state === 'answered' && typeof r.answer === 'string' && !this.answer) {
        try {
          this.answer = await openAnswer(this.keys!.kAns, this.rid!, unb64(r.answer));
        } catch {
          return void this.giveUp('refused', true); // not sealed under OUR key: not the new phone we paired with
        }
      }
      if (this.confirmed && this.answer) {
        this.polling = false;
        return void (await this.commit());
      }
    } finally {
      this.polling = false;
      if (!this.committing) this.schedule(next);
    }
  }

  private giveUp(reason: MoveFailure, del = false): void {
    const had = this.ridB64;
    this.stopTimer();
    this.keys = undefined;
    this.own = undefined;
    if (!this.terminal) this.set({ phase: 'failed', reason });
    if (del && had) void this.del();
  }

  // ---- commit ------------------------------------------------------------------------------------------------

  private async restart(): Promise<void> {
    try {
      await this.h.start();
    } catch {
      /* the UI shows the failure; the engine restarts on the next launch */
    }
  }

  private async commit(): Promise<void> {
    if (this.committing) return;
    this.committing = true;
    const c = this.h.ctx;
    const s = this.h.session;
    this.stopTimer();
    this.set({ phase: 'committing', sas: this.state.sas });
    // the cut point: after stop() no frame is processed, so the snapshot below is exactly this device's state
    await this.h.stop();
    let stage: 'build' | 'send' = 'build';
    try {
      if (c.outbox.size > 0) throw new EngineError('MOVE_FAILED', 'messages are waiting to be sent', { reason: 'not-ready', missing: 'outbox' });
      const a = this.answer!;
      if (a.spkKeyId < 1 || ctEqual(a.deviceId, s.deviceIdBytes) || ctEqual(a.identityPub, s.identityPub)) throw new EngineError('MOVE_FAILED', 'bad answer', { reason: 'refused' });
      await importEcdsaPublic(a.identityPub);
      if (!(await verifySignedPrekey(a.identityPub, a.deviceId, a.spkKeyId, a.spkPub, a.spkSig))) throw new EngineError('MOVE_FAILED', 'bad prekey signature', { reason: 'refused' });
      const ts = c.now();
      const link = buildMoveLinkBytes({ userId: s.userIdBytes, oldDeviceId: s.deviceIdBytes, newDeviceId: a.deviceId, ikNew: a.identityPub, ts });
      const linkSig = await sign(s.identity.privateKey, moveLinkSigInput(link));
      const chains = await readChains(c, new Set([...c.chats.values()].filter((x) => x.state === 'active').map((x) => x.chatId)));
      let container: Bytes | undefined;
      for (const at of ATTEMPTS) {
        const o: BuildOptions = { oldIk: s.identityPub, link, linkSig, prefs: this.prefs, avatars: at.avatars, skipped: at.skipped, ts };
        const bytes = await encodeContainer(toJson(await buildPackage(c, o, chains)));
        if (bytes.length <= MAX_PACKAGE_PLAIN) {
          container = bytes;
          break;
        }
      }
      if (!container) throw new EngineError('MOVE_FAILED', 'the state is too large to move', { reason: 'too-large' });
      const pkg = await sealPackage(this.keys!.kPkg, this.rid!, container);
      stage = 'send';
      await c.api.request('POST', `/api/move/${this.ridB64}/commit`, {
        auth: true,
        body: { link: b64(link), linkSig: b64(linkSig), identityPub: b64(a.identityPub), deviceId: bytesToUuid(a.deviceId), spk: { keyId: a.spkKeyId, pub: b64(a.spkPub), sig: b64(a.spkSig) }, package: b64(pkg) },
      });
      this.keys = undefined;
      this.own = undefined;
      this.answer = undefined;
      this.set({ phase: 'moved' });
    } catch (e) {
      await this.afterCommitFailure(e, stage);
    } finally {
      this.committing = false;
    }
  }

  /** Keeps the device intact unless the server proved it retired this device. */
  private async afterCommitFailure(e: unknown, stage: 'build' | 'send'): Promise<void> {
    const reason: MoveFailure = e instanceof EngineError && e.code === 'MOVE_FAILED' ? ((e.data?.reason as MoveFailure) ?? 'failed') : (reasonOf(e) ?? 'failed');
    if (stage === 'send' && (reason === 'offline' || reason === 'failed' || (e instanceof ApiError && e.status === 401))) {
      // the answer may have been lost AFTER the server committed: a login with this device's key says so (401 device_retired)
      try {
        await this.h.session.login(this.h.ctx.api);
      } catch (x) {
        if (x instanceof EngineError && x.code === 'AUTH' && x.data?.code === 'device_retired') {
          // proven only by a server answer to a login, which a hostile server could forge: NOT an automatic erase. The app shows the
          // "Account moved" screen (the same as after a crash) with an erase button.
          this.keys = undefined;
          this.own = undefined;
          this.h.markMoved();
          this.set({ phase: 'failed', reason: 'moved' });
          return;
        }
      }
    }
    if (reason === 'expired' || reason === 'busy' || reason === 'refused') void this.del();
    this.keys = undefined;
    this.own = undefined;
    this.set({ phase: 'failed', reason });
    await this.restart();
  }
}
