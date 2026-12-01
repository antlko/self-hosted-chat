/**
 * A stand-in for the QR-move endpoints of the Go server (docs/PROTOCOL.md section 16) in front of FakeBackend. It enforces the same state
 * machine and admission rules (state order, party checks by `Authorization: Move`, 409s, link and prekey signatures, single package read), so
 * a client that passes it satisfies the wire contract. A request WITHOUT the Move header is the OLD session. Test helper only.
 */
import type { FetchLike } from '../api/http';
import { ascii, concat, ctEqual, fromBase64Url, toBase64Url } from '../crypto/bytes';
import { parseLink } from '../crypto/continuity';
import { verify, verifySignedPrekey } from '../crypto/identity';
import { sha256 } from '../crypto/primitives';
import type { FakeBackend } from './fake-backend.test-util';
import { uuidToBytes } from './util';

type State = 'open' | 'offered' | 'answered' | 'committed';
interface Row {
  tokenHash: Uint8Array;
  state: State;
  /** who offered: 'real' (the account's old device) or someone else */
  offerer?: string;
  eOld?: string;
  answer?: string;
  pkg?: string;
  expiresAt: number;
}

export class MoveServer {
  readonly rows = new Map<string, Row>();
  private readonly identities = new Map<string, Uint8Array>(); // deviceId -> identityPub
  /** Every request, `METHOD path [new|old]`. */
  readonly calls: string[] = [];
  /** Device ids the server retired: their login answers 401 device_retired. */
  readonly retired = new Set<string>();
  /** The link the commit stored. */
  links: { link: Uint8Array; sig: Uint8Array }[] = [];
  /** Called when a rendezvous is created (before the 201): the new device must already have persisted its keys. */
  onCreate?: () => Promise<void>;
  /** Forces the answer of the next request to a path (`POST /api/move/x/commit` style key: `${method} ${suffix}`). */
  force = new Map<string, { status: number; error?: string } | 'network'>();
  /** Like `force`, but answers the next N requests of a path in order. */
  forceQueue = new Map<string, ({ status: number; error?: string } | 'network')[]>();
  /** The next commit lands but its reply is lost. */
  loseCommitReply = false;
  lastLinkTs = 0;
  origin = 'http://fake';
  now = (): number => Date.now();

  constructor(private readonly be: FakeBackend) {}

  /** A third account that saw the QR offers first. */
  offerAs(rid: string, eOld: Uint8Array, who = 'attacker'): void {
    const r = this.rows.get(rid);
    if (!r || r.state !== 'open') throw new Error('not open');
    r.state = 'offered';
    r.offerer = who;
    r.eOld = toBase64Url(eOld);
  }
  /** Lets the attacker publish an answer-like blob and commit nothing (only state transitions are modelled). */
  get live(): string[] {
    return [...this.rows.keys()];
  }

  fetch: FetchLike = async (url, init) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    const res = (status: number, json?: unknown) => ({ ok: status < 300, status, text: async () => (json === undefined ? '' : JSON.stringify(json)) });
    const err = (status: number, error: string) => res(status, { error });
    const mv = /^\/api\/move(?:\/([A-Za-z0-9_-]+))?(?:\/(offer|answer|commit|package))?$/.exec(path);
    if (path === '/api/register') {
      const body = JSON.parse(init!.body!) as { deviceId: string; identityPub: string };
      this.identities.set(body.deviceId, fromBase64Url(body.identityPub));
      return this.be.fetch(url, init);
    }
    if (path === '/api/auth/login') {
      const body = JSON.parse(init!.body!) as { deviceId: string };
      if (this.retired.has(body.deviceId)) return err(401, 'device_retired');
      return this.be.fetch(url, init);
    }
    if (!mv) return this.be.fetch(url, init);
    if (this.be.down) throw new Error('down');
    const headers = init?.headers ?? {};
    const auth = headers.Authorization ?? headers.authorization;
    const party: 'new' | 'old' = auth?.startsWith('Move ') ? 'new' : 'old';
    this.calls.push(`${method} move${path.replace(/^\/api\/move\/?/, '').replace(/^[A-Za-z0-9_-]+/, '{rid}').replace(/^(?=.)/, '/')} [${party}]`);
    const sfx = path.replace(/^\/api\/move\/?[A-Za-z0-9_-]*/, '');
    const q = this.forceQueue.get(`${method} ${sfx}`);
    const f = q?.length ? q.shift() : this.force.get(`${method} ${sfx}`);
    if (f) {
      if (!q?.length) this.force.delete(`${method} ${sfx}`);
      if (f === 'network') throw new Error('network');
      return err(f.status, f.error ?? 'internal');
    }
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const bin = (k: string): Uint8Array => fromBase64Url(body[k] as string);
    const rid = mv[1];
    const kind = mv[2];

    if (!rid) {
      if (method !== 'POST') return err(404, 'not_found');
      const id = body.rid as string;
      if (bin('rid').length !== 16 || bin('tokenHash').length !== 32) return err(400, 'bad_request');
      if (this.rows.has(id)) return err(409, 'conflict');
      await this.onCreate?.();
      const expiresAt = this.now() + 10 * 60_000;
      this.rows.set(id, { tokenHash: bin('tokenHash'), state: 'open', expiresAt });
      return res(201, { expiresAt: new Date(expiresAt).toISOString() });
    }

    const row = this.rows.get(rid);
    if (row && this.now() > row.expiresAt) this.rows.delete(rid);
    const r = this.rows.get(rid);
    const isNew = !!r && party === 'new' && auth!.startsWith('Move ') && ctEqual(await sha256(fromBase64Url(auth!.slice(5))), r.tokenHash);
    const isOld = !!r && party === 'old' && (r.offerer === 'real' || (kind === 'offer' && r.state === 'open'));

    if (kind === 'offer') {
      if (!r) return err(404, 'not_found');
      if (r.state !== 'open') return err(409, 'bad_state');
      if ([...this.rows.entries()].some(([id, o]) => id !== rid && o.offerer === 'real' && o.state !== 'committed')) return err(409, 'move_active');
      const e = bin('eOld');
      if (e.length !== 65 || e[0] !== 4) return err(400, 'bad_request');
      r.state = 'offered';
      r.offerer = 'real';
      r.eOld = body.eOld as string;
      return res(200, { ok: true });
    }
    if (kind === 'answer') {
      if (!isNew) return err(404, 'not_found');
      const a = bin('answer');
      if (a.length < 1 || a.length > 512) return err(400, 'bad_request');
      if (r!.state !== 'offered') return err(409, 'bad_state');
      r!.state = 'answered';
      r!.answer = body.answer as string;
      return res(200, { ok: true });
    }
    if (kind === 'commit') {
      if (!isOld) return err(404, 'not_found');
      if (r!.state !== 'answered') return err(409, 'bad_state');
      const link = bin('link');
      const linkSig = bin('linkSig');
      const ikNew = bin('identityPub');
      const spk = body.spk as { keyId: number; pub: string; sig: string };
      const pkg = bin('package');
      if (link.length !== 123 || linkSig.length !== 64 || ikNew.length !== 65 || pkg.length < 1 || pkg.length > 8 * 1024 * 1024) return err(pkg.length > 8 * 1024 * 1024 ? 413 : 400, pkg.length > 8 * 1024 * 1024 ? 'too_large' : 'bad_request');
      const l = parseLink(link);
      const oldDev = this.be.deviceId;
      const oldPub = this.identities.get(oldDev);
      if (!l || l.kind !== 'move' || !oldPub || !ctEqual(l.userId, uuidToBytes(this.be.userId)) || !ctEqual(l.oldDeviceId, uuidToBytes(oldDev)) || !ctEqual(l.newDeviceId, uuidToBytes(body.deviceId as string)) || !ctEqual(l.ikNew, ikNew) || l.ts <= this.lastLinkTs || l.ts > this.now() + 10 * 60_000) return err(400, 'bad_link');
      if (!(await verify(oldPub, concat(ascii('cont-v1'), link), linkSig))) return err(400, 'bad_link');
      if (!(await verifySignedPrekey(ikNew, uuidToBytes(body.deviceId as string), spk.keyId, fromBase64Url(spk.pub), fromBase64Url(spk.sig)))) return err(400, 'bad_signature');
      this.lastLinkTs = l.ts;
      this.links.push({ link, sig: linkSig });
      this.identities.set(body.deviceId as string, ikNew);
      this.retired.add(oldDev);
      this.be.deviceId = body.deviceId as string; // the new device is the active one now
      r!.state = 'committed';
      r!.pkg = body.package as string;
      r!.expiresAt = this.now() + 10 * 60_000;
      if (this.loseCommitReply) {
        this.loseCommitReply = false;
        throw new Error('network');
      }
      return res(200, { ok: true });
    }
    if (kind === 'package') {
      if (!isNew || r!.state !== 'committed') return err(404, 'not_found');
      const p = r!.pkg!;
      this.rows.delete(rid);
      return res(200, { package: p });
    }
    // GET / DELETE {rid}
    if (method === 'DELETE') {
      if (isNew || (isOld && r!.state !== 'committed')) {
        this.rows.delete(rid);
        return res(204);
      }
      return err(404, 'not_found');
    }
    if (isNew) return res(200, { state: r!.state, ...(r!.state !== 'open' ? { eOld: r!.eOld } : {}) });
    if (isOld) return res(200, { state: r!.state, ...(r!.answer && r!.state !== 'offered' ? { answer: r!.answer } : {}) });
    return err(404, 'not_found');
  };
}
