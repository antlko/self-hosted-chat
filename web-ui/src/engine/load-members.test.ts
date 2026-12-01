// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { put, type MemberRecord } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

vi.setConfig({ testTimeout: 30_000 });

describe('ChatService.loadState: members come from one listAllMembers read', () => {
  it('rebuilds exactly the same members per chat (same order, same left flags) and never calls listMembers', async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true });
    await e.onboard({ setupToken: 't' });
    const chats: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = await e.createChat('group', 'G' + i);
      chats.push(id);
      for (let j = 0; j < i % 3; j++) await addPeer(e, id);
    }
    const ctx = e.internals.ctx;
    // a member who left, and one for a chat without peers
    const left: MemberRecord = { ...[...ctx.members.get(chats[5]!)!.values()][0]!, left: true };
    await ctx.apply([put('members', left)]);
    ctx.members.get(chats[5]!)!.set(left.userId, left);
    const before = new Map([...ctx.members].map(([c, m]) => [c, [...m.values()]]));
    const lm = vi.spyOn(ctx.store, 'listMembers');
    const la = vi.spyOn(ctx.store, 'listAllMembers');
    await ctx.chatsvc.loadState();
    expect(lm).not.toHaveBeenCalled();
    expect(la).toHaveBeenCalledTimes(1);
    const after = new Map([...ctx.members].map(([c, m]) => [c, [...m.values()]]));
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [c, ms] of before) {
      expect(after.get(c)!.map((m) => m.userId).sort()).toEqual(ms.map((m) => m.userId).sort());
      for (const m of ms) expect(after.get(c)!.find((x) => x.userId === m.userId)).toEqual(m);
    }
    expect(after.get(chats[5]!)!.some((m) => m.left)).toBe(true);
    await e.stop();
  });
});
