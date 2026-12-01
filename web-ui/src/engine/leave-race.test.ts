// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function group() {
  const be = new FakeBackend();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  return { e, chatId };
}

describe('leaving a chat on purpose is never reported as "removed"', () => {
  it('a not_member answer to one of our own frames that overtakes the REST reply still ends as "left"', async () => {
    const { e, chatId } = await group();
    const ctx = e.internals.ctx;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = ctx.api as unknown as { leaveChat: (id: string) => Promise<unknown> };
    const real = api.leaveChat.bind(api);
    // the server has processed the leave, its REST reply is still on the way
    api.leaveChat = async (id: string) => {
      const r = await real(id);
      await gate;
      return r;
    };
    const removedEvents: string[] = [];
    e.events.on('removed', (p) => removedEvents.push(p.chatId));
    const leaving = e.leaveChat(chatId);
    await sleep(30);
    // what the WebSocket delivers in that window: `not_member` for an ack / read / sync / probe of ours
    await ctx.chatsvc.markClosed(chatId, 'removed');
    release();
    await leaving;
    expect(e.getChat(chatId)!.state).toBe('left');
    expect(removedEvents).toEqual([]); // "removed" side effects (links, UI notices) belong to being removed, not to leaving
  });

  it('control: without a leave in progress the same signal still means "removed"', async () => {
    const { e, chatId } = await group();
    await e.internals.ctx.chatsvc.markClosed(chatId, 'removed');
    expect(e.getChat(chatId)!.state).toBe('removed');
  });

  it('a failed leave (offline) does not leave the chat marked as leaving', async () => {
    const { e, chatId } = await group();
    const ctx = e.internals.ctx;
    const api = ctx.api as unknown as { leaveChat: (id: string) => Promise<unknown> };
    api.leaveChat = async () => {
      throw new Error('boom');
    };
    await expect(e.leaveChat(chatId)).rejects.toBeDefined();
    await ctx.chatsvc.markClosed(chatId, 'removed'); // the admin removes us later: that IS "removed"
    expect(e.getChat(chatId)!.state).toBe('removed');
  });
});
