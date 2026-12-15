// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './errors';
import type { WireChatInviteItem } from '../api/types';
import type { Ctx } from './ctx';
import { InviteLinks } from './invitelinks';
import { b64 } from './util';

const id1 = b64(new Uint8Array(16).fill(1));
const id2 = b64(new Uint8Array(16).fill(2));
const item = (id: string, status: WireChatInviteItem['status'], o: Partial<WireChatInviteItem> = {}): WireChatInviteItem => ({
  id, kind: 'chat', chatId: 'c', createdBy: 'u1', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-31T00:00:00Z', maxUses: 1, uses: 0, revokedAt: null, status, ...o,
});
const mk = (api: Record<string, unknown>) => {
  const apply = vi.fn(async () => undefined);
  const getSecret = vi.fn(async () => undefined);
  const c = { api, apply, store: { getSecret } } as unknown as Ctx;
  return { links: new InviteLinks(c), apply, getSecret };
};

describe('chat invite list (admins)', () => {
  it('maps every status, keeps dead invites and never prunes stored links', async () => {
    const listChatInvites = vi.fn(async () => ({ invites: [item(id1, 'revoked', { revokedAt: '2026-01-02T00:00:00Z' }), item(id2, 'expired')] }));
    const { links, apply, getSecret } = mk({ listChatInvites });
    const r = await links.listChat('c');
    expect(listChatInvites).toHaveBeenCalledWith('c');
    expect(r.map((i) => [i.status, i.code, i.revokedAt === null])).toEqual([['revoked', null, false], ['expired', null, true]]);
    expect(getSecret).not.toHaveBeenCalled(); // only active invites can have a usable link
    expect(apply).not.toHaveBeenCalled();
  });

  it('403 / 404 -> NOT_ADMIN, network -> OFFLINE', async () => {
    for (const [e, code] of [[new ApiError(403, 'forbidden'), 'NOT_ADMIN'], [new ApiError(404, 'not_found'), 'NOT_ADMIN'], [new ApiError(0, 'network'), 'OFFLINE']] as const) {
      await expect(mk({ listChatInvites: async () => Promise.reject(e) }).links.listChat('c')).rejects.toMatchObject({ code });
    }
  });
});

describe('purge', () => {
  it('asks the server for a purge and forgets the stored link and proof secret', async () => {
    const deleteInvite = vi.fn(async () => undefined);
    const { links, apply } = mk({ deleteInvite });
    await links.purge(id1);
    expect(deleteInvite).toHaveBeenCalledWith(id1, true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('409 -> INVITE_ACTIVE and nothing is forgotten; 404 counts as gone', async () => {
    const a = mk({ deleteInvite: async () => Promise.reject(new ApiError(409, 'invite_active')) });
    await expect(a.links.purge(id1)).rejects.toMatchObject({ code: 'INVITE_ACTIVE' });
    expect(a.apply).not.toHaveBeenCalled();
    const b = mk({ deleteInvite: async () => Promise.reject(new ApiError(404, 'not_found')) });
    await b.links.purge(id1);
    expect(b.apply).toHaveBeenCalledTimes(1);
  });
});
