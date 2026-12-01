// @vitest-environment node
/** presence.onChats looks only at the chats named by the event (the peers per chat are remembered); the refresh still fires when a direct-chat peer is added or removed. */
import { describe, expect, it, vi } from 'vitest';
import type { MemberRecord } from '../store/types';
import { seedEngine } from './seed.test-util';
import { newUuid } from './util';

vi.setConfig({ testTimeout: 60_000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what: string, fn: () => unknown, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(10);
  }
};

describe('presence.onChats with 1000 chats', () => {
  it('a chat event costs O(named chats), not O(chats x members); a changed peer set still triggers a refresh, an unchanged one does not', async () => {
    const sd = await seedEngine(1000, { start: true });
    const ctx = sd.e.internals.ctx;
    ctx.emitChats(sd.chats[0]!.chatId); // first call: full build, nothing to refresh yet
    await sleep(700);
    const members = vi.spyOn(ctx, 'activeMembers');
    const gets0 = sd.be.presenceGets;
    for (let i = 0; i < 20; i++) ctx.emitChats(sd.chats[i]!.chatId);
    expect(members).toHaveBeenCalledTimes(20); // one per named chat (was 20 x 1000)
    ctx.emitChats(...sd.chats.slice(0, 5).map((c) => c.chatId));
    members.mockClear();
    ctx.emitChats(sd.chats[7]!.chatId, sd.chats[8]!.chatId);
    expect(members).toHaveBeenCalledTimes(2);
    await sleep(700);
    expect(sd.be.presenceGets).toBe(gets0); // peers unchanged: no refresh

    const { chatId } = sd.chats[3]!;
    const extra: MemberRecord = { chatId, userId: newUuid(), deviceId: newUuid(), identityPub: new Uint8Array(65), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    ctx.members.get(chatId)!.set(extra.userId, extra);
    ctx.emitChats(chatId);
    await waitFor('refresh after a new peer', () => sd.be.presenceGets > gets0);
    const gets1 = sd.be.presenceGets;
    ctx.members.get(chatId)!.set(extra.userId, { ...extra, left: true });
    ctx.emitChats(chatId);
    await waitFor('refresh after a peer left', () => sd.be.presenceGets > gets1);
    // a chat that is no longer an active direct chat drops its peers too
    const gets2 = sd.be.presenceGets;
    const other = sd.chats[4]!.chatId;
    ctx.chats.set(other, { ...ctx.chats.get(other)!, state: 'left' });
    ctx.emitChats(other);
    await waitFor('refresh after a chat closed', () => sd.be.presenceGets > gets2);
    await sd.e.stop();
  });
});
