// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';

vi.setConfig({ testTimeout: 30_000 });

async function fresh() {
  const store = new MemoryStore();
  const be = new FakeBackend();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 'tok' });
  const chatId = await e.createChat('group', 'G');
  return { e, be, store, chatId };
}
const links = (store: MemoryStore) => store.listSecretKeys('link:');
const DAYS30 = 30 * 24 * 3600;

describe('active invite links (engine)', () => {
  it('every created invite asks for 30 days; the link is stored sealed and listed with its code', async () => {
    const { e, be, store, chatId } = await fresh();
    const inv = await e.createInvite(chatId);
    const reg = await e.createRegistrationInvite();
    expect(be.inviteRequests.map((r) => r.body.expiresInSec)).toEqual([DAYS30, DAYS30]);
    expect(be.inviteRequests[1]!.body.maxUses).toBe(1);
    expect(await links(store)).toHaveLength(2);
    // sealed at rest: the code never appears in the stored blobs
    for (const k of await links(store)) {
      const blob = (await store.getSecret(k))!.blob;
      expect(Buffer.from(blob).toString('latin1')).not.toContain(inv.code);
      expect(Buffer.from(blob).toString('latin1')).not.toContain(reg.code);
    }
    const list = await e.listInvites();
    expect(list.map((i) => [i.kind, i.code])).toEqual([
      ['registration', reg.code],
      ['chat', inv.code],
    ]);
    expect(list[1]!.chatId).toBe(chatId);
    expect(list[0]!.expiresAt - list[0]!.createdAt).toBe(DAYS30 * 1000);
  });

  it('invites without a stored link (older / other device) are listed with code null', async () => {
    const { e, be } = await fresh();
    be.invites.push({ id: 'AAAAAAAAAAAAAAAAAAAAAA', kind: 'chat', chatId: 'x', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1e6).toISOString(), maxUses: 1, uses: 0 });
    expect((await e.listInvites()).map((i) => i.code)).toEqual([null]);
  });

  it('deleting removes the server invite, the stored link and the join-proof secret; 404 counts as already gone', async () => {
    const { e, be, store, chatId } = await fresh();
    const a = await e.createInvite(chatId);
    const b = await e.createInvite(chatId);
    expect(await store.listSecretKeys('invite:')).toHaveLength(2);
    await e.revokeInvite(a.inviteId);
    expect(be.invites.map((i) => i.id)).toEqual([b.inviteId]);
    expect(await links(store)).toHaveLength(1);
    expect(await store.listSecretKeys('invite:')).toHaveLength(1);
    be.deleteInviteStatus = 404; // gone on the server already
    await e.revokeInvite(b.code); // a full code works too
    expect(await links(store)).toEqual([]);
    expect(await store.listSecretKeys('invite:')).toEqual([]);
    await expect(e.revokeInvite('not an invite')).rejects.toMatchObject({ code: 'BAD_INVITE' });
  });

  it('a failed delete (server error) keeps the stored link', async () => {
    const { e, be, store, chatId } = await fresh();
    const a = await e.createInvite(chatId);
    be.deleteInviteStatus = 500;
    await expect(e.revokeInvite(a.inviteId)).rejects.toMatchObject({ code: 'SERVER' });
    expect(await links(store)).toHaveLength(1);
  });

  it('listing forgets stored links of invites that are no longer live (expired, used up, revoked elsewhere)', async () => {
    const { e, be, store, chatId } = await fresh();
    const keep = await e.createInvite(chatId);
    await e.createInvite(chatId); // this one expires / is used up: the server stops listing it
    expect(await links(store)).toHaveLength(2);
    be.invites = be.invites.filter((i) => i.id === keep.inviteId);
    expect((await e.listInvites()).map((i) => i.id)).toEqual([keep.inviteId]);
    expect(await links(store)).toHaveLength(1);
  });

  it('leaving a chat forgets the stored links of that chat only', async () => {
    const { e, store, chatId } = await fresh();
    const other = await e.createChat('group', 'H');
    await e.createInvite(chatId);
    await e.createInvite(other);
    await e.leaveChat(chatId);
    expect(await links(store)).toHaveLength(1);
  });

  it('sign-out / erase wipes the stored links with everything else', async () => {
    const { e, store, chatId } = await fresh();
    await e.createInvite(chatId);
    expect(await links(store)).toHaveLength(1);
    await e.logoutAndWipe();
    expect(await links(store)).toEqual([]);
  });
});
