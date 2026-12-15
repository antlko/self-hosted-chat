/** Minimal in-process stand-in for the server: enough REST + WS to unit-test the outbox without a network. */
import type { FetchLike } from '../api/http';
import type { ClientFrame, ServerFrame } from '../api/types';
import type { WebSocketFactory, WebSocketLike } from '../api/ws';
import { b64, newUuid } from './util';

export class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(private readonly be: FakeBackend) {
    setTimeout(() => {
      if (this.be.down) return this.drop();
      this.readyState = 1;
      this.onopen?.({});
    }, 1);
  }
  send(data: string): void {
    this.be.onClient(this, JSON.parse(data) as ClientFrame);
  }
  close(): void {
    this.readyState = 3;
    this.be.sockets.delete(this);
  }
  push(f: ServerFrame): void {
    setTimeout(() => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(f) }), 0);
  }
  drop(): void {
    this.readyState = 3;
    this.be.sockets.delete(this);
    this.onclose?.({ code: 1006 });
  }
}

export class FakeBackend {
  /** The server clock minus the local clock (ms), reported in `welcome`. */
  serverClockSkew = 0;
  userId = newUuid();
  deviceId = '';
  sockets = new Set<FakeSocket>();
  down = false;
  holdAcks = false;
  /** clientMsgId -> error code to answer with instead of `sent`. */
  failWith = new Map<string, string>();
  failNext: string | undefined;
  /** Every `send` frame received, duplicates included. */
  received: { chatId: string; clientMsgId: string; envelope: string }[] = [];
  private seqs = new Map<string, number>();
  private bySender = new Map<string, number>();
  private held: ServerFrame[] = [];
  frames: ClientFrame[] = [];
  /** deviceId -> bundle served by GET /api/devices/{id}/bundle. */
  bundles = new Map<string, unknown>();
  /** Optional per-frame interceptor (return true = handled, no default reply). */
  /** What `/api/me` answers: 200 (cookie valid) or e.g. 401 (cookie gone). */
  meStatus = 200;
  /** Answers for the next logins, consumed in order; when empty a login succeeds. `{ status: 0 }` throws a network error. */
  loginPlan: { status: number; error?: string }[] = [];
  challenges = 0;
  logins = 0;
  /** What `DELETE /api/me` answers. */
  deleteMe: { status: number; error?: string } = { status: 204 };
  /** Answers for the next DELETE /api/me calls before `deleteMe` applies. */
  deleteMePlan: { status: number; error?: string }[] = [];
  deleteMeCalls = 0;
  intercept?: (s: FakeSocket, f: ClientFrame) => boolean;
  /** Presence: what GET /api/presence lists (when `showPresence`), the own setting, and every PUT /api/me/presence value. */
  presencePeers: { userId: string; online: boolean; lastSeenAt: string | null }[] = [];
  showPresence = true;
  presenceGets = 0;
  presencePuts: boolean[] = [];
  /** Live invites served by GET /api/invites; POST /api/invites and /api/admin/invites add to it, DELETE removes. */
  invites: { id: string; kind: 'chat' | 'registration'; chatId: string | null; createdAt: string; expiresAt: string; maxUses: number; uses: number }[] = [];
  inviteRequests: { path: string; body: Record<string, unknown> }[] = [];
  /** What DELETE /api/invites/{id} answers (404 = already gone). */
  deleteInviteStatus = 204;
  /** What DELETE /api/chats/{id}/members/me (leave) answers, and how often it was called. */
  leaveStatus = 204;
  leaveCalls = 0;
  /** What PUT /api/chats/{id}/members/{userId} answers, and the calls it received. */
  roleStatus = 204;
  roleCalls: { chatId: string; userId: string; role: unknown }[] = [];

  fetch: FetchLike = async (url, init) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const ok = (status: number, json: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(json) });
    if (this.down) throw new Error('down');
    if (path === '/api/register') {
      this.deviceId = body.deviceId as string;
      return ok(201, { userId: this.userId, deviceId: this.deviceId, role: 'admin' });
    }
    if (path === '/api/auth/challenge') {
      this.challenges++;
      return ok(200, { nonce: b64(crypto.getRandomValues(new Uint8Array(32))), expiresInSec: 60 });
    }
    if (path === '/api/auth/login') {
      this.logins++;
      const step = this.loginPlan.shift();
      if (step?.status === 0) throw new Error('network');
      if (step) return ok(step.status, step.error ? { error: step.error } : {});
      this.meStatus = 200;
      return ok(200, { userId: this.userId, deviceId: this.deviceId });
    }
    if (path === '/api/me' && init?.method === 'DELETE') {
      this.deleteMeCalls++;
      const r = this.deleteMePlan.shift() ?? this.deleteMe;
      if (r.status === 204) return { ok: true, status: 204, text: async () => '' };
      return ok(r.status, { error: r.error });
    }
    if (path === '/api/me' && this.meStatus !== 200) return ok(this.meStatus, { error: 'unauthorized' });
    if (path === '/api/me') return ok(200, { userId: this.userId, deviceId: this.deviceId, role: 'admin', showPresence: this.showPresence });
    if (path === '/api/presence') {
      this.presenceGets++;
      return ok(200, { peers: this.showPresence ? this.presencePeers : [] });
    }
    if (path === '/api/me/presence' && init?.method === 'PUT') {
      this.showPresence = body.show as boolean;
      this.presencePuts.push(this.showPresence);
      return { ok: true, status: 204, text: async () => '' };
    }
    if (path === '/api/invites' && (init?.method ?? 'GET') === 'GET') return ok(200, { invites: this.invites });
    if ((path === '/api/invites' || path === '/api/admin/invites') && init?.method === 'POST') {
      this.inviteRequests.push({ path, body });
      const ttl = (body.expiresInSec as number | undefined) ?? 30 * 86400;
      const now = Date.now();
      const kind = path === '/api/invites' ? 'chat' : 'registration';
      this.invites.unshift({ id: body.id as string, kind, chatId: kind === 'chat' ? (body.chatId as string) : null, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ttl * 1000).toISOString(), maxUses: (body.maxUses as number | undefined) ?? 1, uses: 0 });
      return ok(201, { id: body.id, chatId: body.chatId, expiresAt: new Date(now + ttl * 1000).toISOString() });
    }
    const di = /^\/api\/invites\/([^/]+)$/.exec(path);
    if (di && init?.method === 'DELETE') {
      if (this.deleteInviteStatus === 204) this.invites = this.invites.filter((i) => i.id !== di[1]);
      return this.deleteInviteStatus === 204 ? { ok: true, status: 204, text: async () => '' } : ok(this.deleteInviteStatus, { error: 'not_found' });
    }
    if (/^\/api\/chats\/[^/]+\/members\/me$/.test(path) && init?.method === 'DELETE') {
      this.leaveCalls++;
      return this.leaveStatus === 204 ? { ok: true, status: 204, text: async () => '' } : ok(this.leaveStatus, { error: 'internal' });
    }
    const rm = /^\/api\/chats\/([^/]+)\/members\/([^/]+)$/.exec(path);
    if (rm && init?.method === 'PUT') {
      this.roleCalls.push({ chatId: rm[1]!, userId: rm[2]!, role: body.role });
      return this.roleStatus === 204 ? { ok: true, status: 204, text: async () => '' } : ok(this.roleStatus, { error: 'forbidden' });
    }
    if (path === '/api/chats' && init?.method === 'POST') return ok(201, { chatId: newUuid(), kind: body.kind });
    const m = /^\/api\/devices\/([^/]+)\/bundle$/.exec(path);
    if (m && this.bundles.has(m[1]!)) return ok(200, this.bundles.get(m[1]!));
    return ok(404, { error: 'not_found' });
  };

  webSocket: WebSocketFactory = () => {
    const s = new FakeSocket(this);
    this.sockets.add(s);
    return s;
  };

  onClient(s: FakeSocket, f: ClientFrame): void {
    this.frames.push(f);
    if (this.intercept?.(s, f)) return;
    switch (f.t) {
      case 'hello':
        s.push({ t: 'welcome', serverTime: Date.now() + this.serverClockSkew, userId: this.userId, deviceId: this.deviceId });
        return;
      case 'sync_more':
        if (f.ref?.startsWith('sync:')) s.push({ t: 'msgs', chatId: f.chatId, items: [], hasMore: false });
        return;
      case 'ping':
        s.push({ t: 'pong' });
        return;
      case 'send': {
        this.received.push({ chatId: f.chatId, clientMsgId: f.clientMsgId, envelope: f.envelope });
        const code = this.failWith.get(f.clientMsgId) ?? this.failNext;
        if (code) {
          this.failNext = undefined;
          s.push({ t: 'error', code, ref: f.clientMsgId });
          return;
        }
        const key = `${f.chatId}/${f.clientMsgId}`;
        let seq = this.bySender.get(key);
        if (seq === undefined) {
          seq = (this.seqs.get(f.chatId) ?? 0) + 1;
          this.seqs.set(f.chatId, seq);
          this.bySender.set(key, seq);
        }
        const sent: ServerFrame = { t: 'sent', clientMsgId: f.clientMsgId, chatId: f.chatId, seq, ts: Date.now() };
        if (this.holdAcks) this.held.push(sent);
        else s.push(sent);
        return;
      }
      default:
    }
  }

  /** Push a (possibly hostile) server frame to the connected client. */
  inject(f: ServerFrame): void {
    [...this.sockets][0]?.push(f);
  }
  releaseAcks(): void {
    this.holdAcks = false;
    const s = [...this.sockets][0];
    for (const f of this.held.splice(0)) s?.push(f);
  }
  dropAll(): void {
    for (const s of [...this.sockets]) s.drop();
  }
  get distinctSent(): number {
    return new Set(this.received.map((r) => r.clientMsgId)).size;
  }
}
