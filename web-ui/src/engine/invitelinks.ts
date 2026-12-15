/**
 * "Active invite links": list, delete and remember the links this account created.
 * The invite secret lives only in the link (URL fragment), so the server cannot return links. The engine keeps one sealed record per invite
 * in the `secrets` table (`link:<idHex>`, same sealing as the existing `invite:<idHex>` records) so Settings can offer Copy/Share later.
 * A record is removed when the invite is deleted, found revoked/expired/used up on the server (every list), when its chat is left/removed,
 * and with everything else on sign-out / erase (the whole store is cleared).
 */
import { decodeInvite } from '../crypto';
import type { WireChatInviteItem, WireInviteListItem } from '../api/types';
import { ApiError, EngineError } from './errors';
import { type StoreOp, del, put } from '../store/types';
import type { Ctx } from './ctx';
import { dec, enc } from './text';
import type { ChatInviteView, InviteLinkView } from './types';
import { b64, hex, unb64 } from './util';

const PREFIX = 'link:';
const label = (idHex: string): string => `${PREFIX}${idHex}`;
const LIST_CAP = 200; // the server's hard cap: with a full page nothing may be pruned (older invites may be beyond it)

interface LinkRecord {
  code: string;
  kind: 'chat' | 'registration';
  chatId: string | null;
}

export class InviteLinks {
  constructor(private readonly c: Ctx) {}

  /** Stores the code of a freshly created invite. Never throws: a failure only means "no Copy button" later. */
  async remember(inviteIdB64: string, code: string, kind: 'chat' | 'registration', chatId: string | null): Promise<void> {
    try {
      const key = label(hex(unb64(inviteIdB64)));
      const rec: LinkRecord = { code, kind, chatId };
      const blob = await this.c.session.seal(key, enc.encode(JSON.stringify(rec)));
      await this.c.apply([put('secrets', { key, blob })]);
    } catch {
      /* ignore */
    }
  }

  private async read(key: string): Promise<LinkRecord | undefined> {
    const rec = await this.c.store.getSecret(key);
    if (!rec) return undefined;
    try {
      const j = JSON.parse(dec.decode(await this.c.session.open(key, rec.blob))) as LinkRecord;
      return typeof j.code === 'string' ? j : undefined;
    } catch {
      return undefined; // unreadable: treated as "no link"
    }
  }

  /** Live invites from the server joined with locally stored codes. Prunes stored codes of invites that are no longer live. */
  async list(): Promise<InviteLinkView[]> {
    const before = await this.c.store.listSecretKeys(PREFIX); // only records that existed before the request may be pruned
    let items: WireInviteListItem[];
    try {
      items = (await this.c.api.listInvites()).invites ?? [];
    } catch (e) {
      if (e instanceof ApiError) throw new EngineError(e.isNetwork ? 'OFFLINE' : e.status === 401 ? 'AUTH' : 'SERVER', `list failed (${e.code})`);
      throw e;
    }
    const live = new Set<string>();
    const out: InviteLinkView[] = [];
    for (const it of items) {
      const idHex = hex(unb64(it.id));
      live.add(label(idHex));
      const rec = await this.read(label(idHex));
      out.push({ id: it.id, kind: it.kind, chatId: it.chatId, createdAt: Date.parse(it.createdAt), expiresAt: Date.parse(it.expiresAt), maxUses: it.maxUses, uses: it.uses, code: rec?.code ?? null });
    }
    if (items.length < LIST_CAP) {
      const stale = before.filter((k) => !live.has(k));
      if (stale.length) await this.c.apply(stale.map((k) => del('secrets', k)));
    }
    return out;
  }

  /** All invites of a chat (admins only) joined with locally stored codes. Never prunes: dead invites stay listed until purged. */
  async listChat(chatId: string): Promise<ChatInviteView[]> {
    let items: WireChatInviteItem[];
    try {
      items = (await this.c.api.listChatInvites(chatId)).invites ?? [];
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 403 || e.status === 404) throw new EngineError('NOT_ADMIN', `list failed (${e.code})`);
        throw new EngineError(e.isNetwork ? 'OFFLINE' : e.status === 401 ? 'AUTH' : 'SERVER', `list failed (${e.code})`);
      }
      throw e;
    }
    const out: ChatInviteView[] = [];
    for (const it of items) {
      const rec = it.status === 'active' ? await this.read(label(hex(unb64(it.id)))) : undefined;
      out.push({
        id: it.id,
        createdBy: it.createdBy,
        createdAt: Date.parse(it.createdAt),
        expiresAt: Date.parse(it.expiresAt),
        maxUses: it.maxUses,
        uses: it.uses,
        revokedAt: it.revokedAt ? Date.parse(it.revokedAt) : null,
        status: it.status,
        code: rec?.code ?? null,
      });
    }
    return out;
  }

  /** Hard-deletes an inactive invite on the server (404 = already gone) and forgets its stored code. An invite that still works is refused (INVITE_ACTIVE). */
  async purge(id: string): Promise<void> {
    try {
      await this.c.api.deleteInvite(id, true);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.isNetwork) throw new EngineError('OFFLINE');
      if (e.status === 401) throw new EngineError('AUTH');
      if (e.status === 409) throw new EngineError('INVITE_ACTIVE', 'invite still active');
      if (e.status !== 404) throw new EngineError('SERVER', `request failed (${e.code})`, { code: e.code });
    }
    const idHex = hex(unb64(id));
    await this.c.apply([del('secrets', label(idHex)), del('secrets', `invite:${idHex}`)]);
  }

  /** Deletes an invite on the server (404 = already gone) and forgets the stored code and the join-proof secret. Accepts an invite id or a full code. */
  async revoke(idOrCode: string): Promise<void> {
    const raw = idOrCode.trim();
    let id: Uint8Array;
    try {
      id = raw.length === 64 ? decodeInvite(raw).inviteId : unb64(raw);
    } catch {
      throw new EngineError('BAD_INVITE', 'malformed invite');
    }
    if (id.length !== 16) throw new EngineError('BAD_INVITE', 'malformed invite');
    try {
      await this.c.api.deleteInvite(b64(id));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.isNetwork) throw new EngineError('OFFLINE');
      if (e.status === 401) throw new EngineError('AUTH');
      if (e.status !== 404) throw new EngineError('SERVER', `request failed (${e.code})`, { code: e.code });
    }
    await this.c.apply([del('secrets', label(hex(id))), del('secrets', `invite:${hex(id)}`)]);
  }

  /** The chat was left or we were removed: the server revoked our invites for it, so forget their stored codes. */
  async forgetChat(chatId: string): Promise<void> {
    try {
      const ops: StoreOp[] = [];
      for (const key of await this.c.store.listSecretKeys(PREFIX)) {
        if ((await this.read(key))?.chatId === chatId) ops.push(del('secrets', key));
      }
      if (ops.length) await this.c.apply(ops);
    } catch {
      /* the next list() prunes it anyway */
    }
  }
}
