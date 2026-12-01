/**
 * A stand-in for the recovery endpoints of the Go server (docs/PROTOCOL.md section 15) in front of FakeBackend. It enforces the SAME admission
 * rules as the backend (attestation signature, nonce, recoverySig over the Origin, link repeats the request, linkSig under RK, SPK signature),
 * so a client that passes it satisfies the wire contract. Test helper only.
 */
import type { FetchLike } from '../api/http';
import { ascii, concat, ctEqual, fromBase64Url, toBase64Url, toHex } from '../crypto/bytes';
import { verify, verifySignedPrekey } from '../crypto/identity';
import { parseLink } from '../crypto/continuity';
import type { FakeBackend } from './fake-backend.test-util';
import { uuidToBytes } from './util';

interface Row {
  rkPub: Uint8Array;
  rka: Uint8Array;
  blob: string;
}

export class RecoveryServer {
  private readonly identities = new Map<string, Uint8Array>(); // deviceId -> identityPub
  private rows = new Map<string, Row>(); // hex(locator) -> row (one per user here)
  private nonces = new Map<string, string>(); // nonce -> hex(locator)
  /** Requests seen per path, for assertions. */
  readonly calls: string[] = [];
  /** Forces the next answer of a path (`'/api/recovery/start'` -> 429, ...). */
  force = new Map<string, number>();
  /** When set, the answer of the next `complete` is lost (the request lands, the client sees a network error). */
  loseCompleteReply = false;
  /** The next final request (`complete` / `restore/complete`) never reaches the server (network error). */
  dropRequest = false;
  /** Answers for the next login attempts, consumed in order (a missing `status` entry = proceed). */
  loginPlan: { status: number; error?: string }[] = [];
  /** A hostile or broken server answers `complete` for another account. */
  answerForOtherUser = false;
  /** The origin the server sees (signed into recoverySig). */
  origin = 'http://fake';
  lastLinkTs = 0;
  /** Restore tokens (admin links): token -> expired? */
  tokens = new Map<string, 'live' | 'used'>();
  completed = 0;

  constructor(private readonly be: FakeBackend) {}

  get hasRow(): boolean {
    return this.rows.size > 0;
  }

  fetch: FetchLike = async (url, init) => {
    if (this.be.down) throw new Error('down');
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const res = (status: number, json?: unknown) => ({ ok: status < 300, status, text: async () => (json === undefined ? '' : JSON.stringify(json)) });
    const err = (status: number, error: string) => res(status, { error });
    if (path.startsWith('/api/recovery/') || path.startsWith('/api/restore/') || path === '/api/me/recovery') {
      this.calls.push(`${method} ${path}`);
      const f = this.force.get(path);
      if (f) {
        this.force.delete(path);
        return err(f, f === 429 ? 'rate_limited' : 'not_found');
      }
    }
    if (path === '/api/register') {
      const r = await this.be.fetch(url, init);
      this.identities.set(body.deviceId as string, fromBase64Url(body.identityPub as string));
      return r;
    }
    const bin = (k: string): Uint8Array => fromBase64Url(body[k] as string);

    if (path === '/api/me/recovery') {
      if (method === 'GET') {
        const row = this.rows.values().next().value as (Row & { at?: number }) | undefined;
        return res(200, row ? { exists: true, createdAt: new Date().toISOString() } : { exists: false });
      }
      if (method === 'DELETE') {
        this.rows.clear();
        return res(204);
      }
      if (method === 'PUT') {
        const locator = bin('locator');
        const rkPub = bin('rkPub');
        const rka = bin('rka');
        const rkaSig = bin('rkaSig');
        const blob = bin('blob');
        if (locator.length !== 32 || rkPub.length !== 65 || rka.length !== 106 || rkaSig.length !== 64 || blob.length < 1 || blob.length > 512) return err(400, 'bad_request');
        const attOk =
          rka[0] === 1 &&
          ctEqual(rka.slice(1, 17), uuidToBytes(this.be.userId)) &&
          ctEqual(rka.slice(17, 33), uuidToBytes(this.be.deviceId)) &&
          ctEqual(rka.slice(33, 98), rkPub) &&
          (await verify(this.identities.get(this.be.deviceId)!, concat(ascii('rk-v1'), rka), rkaSig));
        if (!attOk) return err(400, 'bad_attestation');
        this.rows.clear(); // one code per user: a new one replaces the old
        this.rows.set(toHex(locator), { rkPub, rka, blob: body.blob as string });
        return res(200, { exists: true, createdAt: new Date().toISOString() });
      }
    }

    if (path === '/api/recovery/start' && method === 'POST') {
      const loc = typeof body.locator === 'string' ? fromBase64Url(body.locator) : new Uint8Array(0);
      const row = this.rows.get(toHex(loc));
      if (!row) return err(404, 'not_found');
      const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      this.nonces.set(nonce, toHex(loc));
      return res(200, { userId: this.be.userId, activeDeviceId: this.be.deviceId, blob: row.blob, nonce });
    }

    if ((path === '/api/recovery/complete' || path === '/api/restore/complete') && method === 'POST' && this.dropRequest) {
      this.dropRequest = false;
      throw new Error('network');
    }
    if (path === '/api/recovery/complete' && method === 'POST') {
      const locHex = toHex(bin('locator'));
      const nonceText = body.nonce as string;
      if (this.nonces.get(nonceText) !== locHex) return err(401, 'invalid_credentials');
      this.nonces.delete(nonceText); // consumed by the first complete, whatever the outcome
      const row = this.rows.get(locHex);
      if (!row) return err(404, 'not_found');
      const link = bin('link');
      const identityPub = bin('identityPub');
      const spk = body.spk as { keyId: number; pub: string; sig: string };
      const newDeviceId = body.deviceId as string;
      const l = parseLink(link);
      if (!l || l.kind !== 'recovery' || link.length !== 123) return err(400, 'bad_link');
      if (
        !ctEqual(l.userId, uuidToBytes(this.be.userId)) ||
        !ctEqual(l.oldDeviceId, uuidToBytes(this.be.deviceId)) ||
        !ctEqual(l.newDeviceId, uuidToBytes(newDeviceId)) ||
        !ctEqual(l.ikNew, identityPub) ||
        l.ts <= this.lastLinkTs ||
        l.ts > Date.now() + 10 * 60_000
      ) {
        return err(400, 'bad_link');
      }
      if (!(await verify(row.rkPub, concat(ascii('recover-v1'), ascii(this.origin), fromBase64Url(nonceText)), bin('recoverySig')))) return err(401, 'invalid_credentials');
      if (!(await verify(row.rkPub, concat(ascii('cont-v1'), link), bin('linkSig')))) return err(401, 'invalid_credentials');
      if (!(await verifySignedPrekey(identityPub, uuidToBytes(newDeviceId), spk.keyId, fromBase64Url(spk.pub), fromBase64Url(spk.sig)))) return err(400, 'bad_signature');
      this.lastLinkTs = l.ts;
      this.rows.delete(locHex); // single use
      this.identities.set(newDeviceId, identityPub);
      this.be.deviceId = newDeviceId;
      this.completed++;
      if (this.loseCompleteReply) {
        this.loseCompleteReply = false;
        throw new Error('network');
      }
      return res(200, { userId: this.answerForOtherUser ? '11111111-1111-4111-8111-111111111111' : this.be.userId, deviceId: newDeviceId, role: 'admin' });
    }

    if (path === '/api/restore/complete' && method === 'POST') {
      const token = body.token as string;
      if (this.tokens.get(token) !== 'live') return err(404, 'not_found');
      const identityPub = bin('identityPub');
      const spk = body.spk as { keyId: number; pub: string; sig: string };
      const newDeviceId = body.deviceId as string;
      if (!(await verifySignedPrekey(identityPub, uuidToBytes(newDeviceId), spk.keyId, fromBase64Url(spk.pub), fromBase64Url(spk.sig)))) return err(400, 'bad_signature');
      this.tokens.set(token, 'used');
      this.identities.set(newDeviceId, identityPub);
      this.be.deviceId = newDeviceId;
      this.completed++;
      return res(200, { userId: this.be.userId, deviceId: newDeviceId, role: 'admin' });
    }

    if (path === '/api/auth/login' && method === 'POST') {
      const step = this.loginPlan.shift();
      if (step) return err(step.status, step.error ?? 'unknown');
      const dev = body.deviceId as string;
      const idPub = this.identities.get(dev);
      if (!idPub || dev !== this.be.deviceId) return err(401, 'invalid_credentials');
      // the fake challenge nonce is not tracked: verify only that the signature is by this device's key over its own nonce
      const ok = await verify(idPub, concat(ascii('auth-v1'), ascii(this.origin), fromBase64Url(body.nonce as string)), fromBase64Url(body.sig as string));
      if (!ok) return err(401, 'invalid_credentials');
    }
    return this.be.fetch(url, init);
  };
}

