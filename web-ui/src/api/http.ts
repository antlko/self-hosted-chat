import { ApiError } from '../engine/errors';
import type { ChatKind, InviteInfo, JoinResponse, MeResponse, PutRecoveryRequest, RecoveryCompleteRequest, RecoveryStartResponse, RecoveryStatusResponse, RegisterRequest, RegisterResponse, RestoreCompleteRequest, WireBundle, WireChatInviteItem, WireInviteListItem, WirePresence, WireSpk } from './types';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; credentials?: 'same-origin' | 'include' | 'omit' }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export interface ApiClientOptions {
  /** '' for same-origin (browser) or e.g. 'http://127.0.0.1:8080' (tests). No trailing slash. */
  baseUrl: string;
  fetch: FetchLike;
  timeoutMs?: number;
  /**
   * Called once when an authenticated call gets 401. Resolve true after a successful silent re-login
   * and the call is retried once.
   */
  reauth?: () => Promise<boolean>;
}

/** Typed REST client for docs/BACKEND.md. All failures are ApiError (status 0 = network). */
export class ApiClient {
  constructor(private readonly o: ApiClientOptions) {}

  private async raw<T>(method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<T> {
    const ctl = new AbortController();
    const timer = globalThis.setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 15_000);
    try {
      const res = await this.o.fetch(this.o.baseUrl + path, {
        method,
        credentials: 'same-origin',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
      const text = await res.text();
      let json: unknown;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
      }
      if (!res.ok) {
        const code = typeof (json as { error?: unknown })?.error === 'string' ? (json as { error: string }).error : 'unknown';
        throw new ApiError(res.status, code);
      }
      return json as T;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(0, 'network');
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  private async authed<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.raw<T>(method, path, body);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && this.o.reauth && (await this.o.reauth())) return this.raw<T>(method, path, body);
      throw e;
    }
  }

  /** Generic JSON call for lazy feature modules (QR move, docs/PROTOCOL.md 16): the same error mapping as every other call. `auth` = retry once after a silent re-login on 401. */
  request<T>(method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; auth?: boolean } = {}): Promise<T> {
    return o.auth ? this.authed<T>(method, path, o.body) : this.raw<T>(method, path, o.body, o.headers);
  }

  register(req: RegisterRequest): Promise<RegisterResponse> {
    return this.raw('POST', '/api/register', req);
  }
  /** Public: which first screen to show. */
  registrationMode(): Promise<{ mode: 'open' | 'invite' | 'closed' }> {
    return this.raw('GET', '/api/registration');
  }
  challenge(deviceId: string): Promise<{ nonce: string; expiresInSec: number }> {
    return this.raw('POST', '/api/auth/challenge', { deviceId });
  }
  login(deviceId: string, nonce: string, sig: string): Promise<{ userId: string; deviceId: string }> {
    return this.raw('POST', '/api/auth/login', { deviceId, nonce, sig });
  }
  // ---- recovery code (docs/PROTOCOL.md section 15) ------------------------------------------------------
  getRecovery(): Promise<RecoveryStatusResponse> {
    return this.authed('GET', '/api/me/recovery');
  }
  putRecovery(req: PutRecoveryRequest): Promise<{ exists: true; createdAt: string }> {
    return this.authed('PUT', '/api/me/recovery', req);
  }
  deleteRecovery(): Promise<void> {
    return this.authed('DELETE', '/api/me/recovery');
  }
  /** No session: a new device. 404 not_found is deliberately generic (unknown code and deleted account look the same). */
  recoveryStart(locator: string): Promise<RecoveryStartResponse> {
    return this.raw('POST', '/api/recovery/start', { locator });
  }
  recoveryComplete(req: RecoveryCompleteRequest): Promise<RegisterResponse> {
    return this.raw('POST', '/api/recovery/complete', req);
  }
  restoreComplete(req: RestoreCompleteRequest): Promise<RegisterResponse> {
    return this.raw('POST', '/api/restore/complete', req);
  }
  /** Admin session: a one-time restore token for a user (24 h). */
  adminRestore(userId: string): Promise<{ token: string; expiresAt: string | number }> {
    return this.authed('POST', `/api/admin/users/${userId}/restore`);
  }

  logout(): Promise<void> {
    return this.raw('POST', '/api/logout');
  }
  /** Account deletion (session cookie only; no re-auth retry: the engine decides what a 401 means). 204 on success. */
  deleteMe(): Promise<void> {
    return this.raw('DELETE', '/api/me');
  }
  me(): Promise<MeResponse> {
    return this.raw('GET', '/api/me');
  }
  getBundle(deviceId: string): Promise<WireBundle> {
    return this.authed('GET', `/api/devices/${deviceId}/bundle`);
  }
  putPrekey(spk: WireSpk): Promise<void> {
    return this.authed('PUT', '/api/prekeys', { spk });
  }
  createChat(kind: ChatKind): Promise<{ chatId: string; kind: ChatKind }> {
    return this.authed('POST', '/api/chats', { kind });
  }
  createInvite(id: string, chatId: string, expiresInSec?: number): Promise<{ id: string; chatId: string; expiresAt: string | number }> {
    return this.authed('POST', '/api/invites', { id, chatId, expiresInSec });
  }
  /** Unauthenticated lookup; includes the inviter's bundle. */
  getInvite(id: string): Promise<InviteInfo> {
    return this.raw('GET', `/api/invites/${id}`);
  }
  joinInvite(id: string, proof: string): Promise<JoinResponse> {
    return this.authed('POST', `/api/invites/${id}/join`, { proof });
  }
  /** Admin-only: a registration invite (id = 16 random bytes, base64url). */
  createRegistrationInvite(id: string, expiresInSec: number, maxUses: number): Promise<{ id: string; expiresAt: string | number; maxUses: number }> {
    return this.authed('POST', '/api/admin/invites', { id, expiresInSec, maxUses });
  }
  listInvites(): Promise<{ invites: WireInviteListItem[] }> {
    return this.authed('GET', '/api/invites');
  }
  presence(): Promise<{ peers: WirePresence[] }> {
    return this.authed('GET', '/api/presence');
  }
  setShowPresence(show: boolean): Promise<void> {
    return this.authed('PUT', '/api/me/presence', { show });
  }
  /** `purge` hard-deletes an inactive invite (409 `invite_active` while it still works); without it the invite is revoked. */
  deleteInvite(id: string, purge = false): Promise<void> {
    return this.authed('DELETE', `/api/invites/${id}${purge ? '?purge=1' : ''}`);
  }
  /** Admins only: every invite of the chat, including revoked / expired / used-up ones, newest first. */
  listChatInvites(chatId: string): Promise<{ invites: WireChatInviteItem[] }> {
    return this.authed('GET', `/api/chats/${chatId}/invites`);
  }
  leaveChat(chatId: string): Promise<void> {
    return this.authed('DELETE', `/api/chats/${chatId}/members/me`);
  }
  removeMember(chatId: string, userId: string): Promise<void> {
    return this.authed('DELETE', `/api/chats/${chatId}/members/${userId}`);
  }
  /** Group admin only: promote (`admin`) or demote (`member`) another active member. */
  setMemberRole(chatId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
    return this.authed('PUT', `/api/chats/${chatId}/members/${userId}`, { role });
  }
  turn(): Promise<{ username: string; password: string; ttl: number; urls: string[]; direct?: boolean; stun?: string[] }> {
    return this.authed('GET', '/api/turn');
  }
}
