// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import type { EngineOptions } from './types';

vi.setConfig({ testTimeout: 30_000 }); // CPU-heavy tests run in parallel workers

const waitFor = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function setup(opts: Partial<EngineOptions> = {}, store = new MemoryStore(), be = new FakeBackend()) {
  const mk = () =>
    Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000, ackDebounceMs: 5, sendRetryMs: 30, ...opts });
  return { store, be, mk };
}

async function registered(opts: Partial<EngineOptions> = {}) {
  const s = await setup(opts);
  let e = await s.mk();
  await e.onboard({ setupToken: 'tok' });
  const chatId = await e.createChat('direct');
  return { ...s, e, chatId, restart: async () => ((await e.stop(), (e = await s.mk())), e) };
}

const statuses = async (e: Engine, chatId: string) => (await e.loadLatest(chatId, 100)).messages.map((m) => m.status);

describe('outbox: encrypt once, persist before send, resend identical bytes', () => {
  it('reconnect and engine restart resend the same envelope with the same clientMsgId; duplicates never create rows', async () => {
    const r = await registered();
    await r.e.start();
    await waitFor('online', () => r.e.connectionState === 'connected');
    r.be.holdAcks = true;
    const ids = [await r.e.sendText(r.chatId, 'a'), await r.e.sendText(r.chatId, 'b'), await r.e.sendText(r.chatId, 'c')];
    await waitFor('3 sent frames', () => r.be.received.length === 3);
    const first = r.be.received.map((x) => x.envelope);
    const nAfterSeal = r.e.internals.ctx.keys.senders.get(r.chatId)!.chain.n;
    expect(nAfterSeal).toBe(3);

    // acks lost with the connection: the same frames go out again, byte for byte
    r.be.dropAll();
    await waitFor('resend after reconnect', () => r.be.received.length >= 6, 8000);
    expect(r.be.received.slice(3, 6).map((x) => x.envelope)).toEqual(first);
    expect(r.be.received.slice(3, 6).map((x) => x.clientMsgId)).toEqual(ids);
    expect(r.e.internals.ctx.keys.senders.get(r.chatId)!.chain.n).toBe(nAfterSeal); // not re-sealed

    // restart the engine from the persisted store only
    const e2 = await r.restart();
    expect((await r.store.listOutbox()).map((o) => o.clientMsgId)).toEqual(ids);
    await e2.start();
    await waitFor('resend after restart', () => r.be.received.length >= 9, 8000);
    expect(r.be.received.slice(-3).map((x) => x.envelope)).toEqual(first);
    expect((await e2.internals.ctx.keys.loadSender(r.chatId))!.chain.n).toBe(nAfterSeal);
    expect(r.be.distinctSent).toBe(3);

    // acks finally arrive: clocks become 1 check, outbox empties, order = seq order
    r.be.releaseAcks();
    // (held acks belonged to the old socket; the engine resends and the fake answers idempotently)
    r.be.dropAll();
    await waitFor('outbox drained', async () => (await r.store.listOutbox()).length === 0, 8000);
    expect(await statuses(e2, r.chatId)).toEqual(['sent', 'sent', 'sent']);
    const msgs = (await e2.loadLatest(r.chatId, 10)).messages;
    expect(msgs.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(msgs.map((m) => m.clientMsgId)).toEqual(ids);
    expect(r.be.distinctSent).toBe(3);
    await e2.stop();
  });

  it('while offline messages queue as pending and the send window caps unacked frames', async () => {
    const r = await registered();
    for (let i = 0; i < 100; i++) await r.e.sendText(r.chatId, `m${i}`);
    expect(new Set(await statuses(r.e, r.chatId))).toEqual(new Set(['pending']));
    r.be.holdAcks = true;
    await r.e.start();
    await waitFor('window filled', () => r.be.distinctSent === 64);
    await new Promise((x) => setTimeout(x, 150));
    expect(r.be.distinctSent).toBe(64); // WINDOW: no more than 64 unacked at once
    r.be.holdAcks = false;
    r.be.dropAll(); // held acks are lost with the socket; everything is resent and answered
    await waitFor('all acked', async () => (await r.store.listOutbox()).length === 0, 15000);
    const m = (await r.e.loadLatest(r.chatId, 200)).messages;
    expect(m.map((x) => (x.body as { text: string }).text)).toEqual([...Array(100)].map((_, i) => `m${i}`));
    expect(m.map((x) => x.seq)).toEqual([...Array(100)].map((_, i) => i + 1));
    await r.e.stop();
  }, 30000);
});

describe('send failure states', () => {
  it('permanent error -> failed (typed code), retry re-queues the same item; transient error retries by itself', async () => {
    const r = await registered();
    await r.e.start();
    await waitFor('online', () => r.e.connectionState === 'connected');
    r.be.failNext = 'bad_request'; // the next send frame (the first message) is refused
    const bad = await r.e.sendText(r.chatId, 'rejected');
    await r.e.sendText(r.chatId, 'fine');
    await waitFor('failed state', async () => (await statuses(r.e, r.chatId)).includes('failed'));
    const views = (await r.e.loadLatest(r.chatId, 10)).messages;
    expect(views.find((v) => v.clientMsgId === bad)).toMatchObject({ status: 'failed', failure: 'bad_request', seq: null });
    await waitFor('other message still sent', async () => (await r.e.loadLatest(r.chatId, 10)).messages.some((v) => v.seq !== null));
    const envelope = r.be.received.find((x) => x.clientMsgId === bad)!.envelope;
    await r.e.retrySend(bad);
    await waitFor('retried and acked', async () => (await r.store.listOutbox()).length === 0);
    expect(r.be.received.filter((x) => x.clientMsgId === bad).every((x) => x.envelope === envelope)).toBe(true);

    r.be.failNext = 'rate_limited';
    const id = await r.e.sendText(r.chatId, 'later');
    await waitFor('transient error retried automatically', async () => (await r.store.listOutbox()).length === 0, 5000);
    expect(r.be.received.filter((x) => x.clientMsgId === id).length).toBeGreaterThanOrEqual(2);
    expect((await r.e.loadLatest(r.chatId, 10)).messages.map((m) => m.status)).toEqual(['sent', 'sent', 'sent']);

    // discarding a failed item removes it
    r.be.failNext = 'bad_request';
    const d = await r.e.sendText(r.chatId, 'drop me');
    await waitFor('failed', async () => (await r.store.listOutbox()).some((o) => o.state === 'failed'));
    await r.e.discardFailed(d);
    expect(await r.store.listOutbox()).toEqual([]);
    await r.e.stop();
  });

  it('not_member closes the chat: items fail, typed CHAT_CLOSED afterwards, removed event', async () => {
    const r = await registered();
    const removed: string[] = [];
    r.e.events.on('removed', (p) => removed.push(p.chatId));
    await r.e.start();
    await waitFor('online', () => r.e.connectionState === 'connected');
    r.be.failNext = 'not_member';
    const id = await r.e.sendText(r.chatId, 'x');
    await waitFor('closed', () => r.e.getChat(r.chatId)!.state === 'removed');
    expect(removed).toEqual([r.chatId]);
    expect(((await r.e.loadLatest(r.chatId, 5)).messages.find((m) => m.clientMsgId === id))).toMatchObject({ status: 'failed', failure: 'not_member' });
    await expect(r.e.sendText(r.chatId, 'y')).rejects.toMatchObject({ code: 'CHAT_CLOSED' });
    await r.e.stop();
  });

  it('argument and state errors are typed', async () => {
    const s = await setup();
    const e = await s.mk();
    expect(e.sessionState).toBe('unregistered');
    await expect(e.start()).rejects.toMatchObject({ code: 'NOT_REGISTERED' });
    await expect(e.onboard({})).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(e.onboard({ setupToken: 'a', inviteCode: 'b' })).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await e.onboard({ setupToken: 't' });
    await expect(e.onboard({ setupToken: 't' })).rejects.toMatchObject({ code: 'ALREADY_REGISTERED' });
    const chatId = await e.createChat('direct');
    expect(() => e.sendText(chatId, '')).toThrowError(expect.objectContaining({ code: 'BAD_ARGUMENT' }));
    await expect(e.sendText(chatId, 'x'.repeat(70_000))).rejects.toMatchObject({ code: 'MESSAGE_TOO_LARGE' });
    await expect(e.sendText('00000000-0000-4000-8000-000000000000', 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(e.createInvite('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(e.removeMember(chatId, 'x')).rejects.toMatchObject({ code: 'NOT_GROUP' });
  });
});

describe('same-chat ordering under back-off', () => {
  it('a rate-limited item blocks everything newer in ITS chat (other chats continue) until it is sent', async () => {
    // The back-off is long relative to scheduling jitter: every assertion below is about ORDER, not about elapsed wall-clock time.
    const r = await registered({ sendRetryMs: 1500 });
    const other = await r.e.createChat('direct');
    await r.e.start();
    await waitFor('online', () => r.e.connectionState === 'connected');
    r.be.failNext = 'rate_limited';
    const m1 = await r.e.sendText(r.chatId, 'm1');
    await waitFor('m1 refused once', () => r.be.received.length === 1);
    // Frames are handled strictly in order: once a later (harmless) frame has been handled, the refusal of m1 has been processed too,
    // i.e. m1 is backed off. No sleeping: the previous 40 ms guess was the flake under load.
    let handled = false;
    r.e.events.on('call', () => (handled = true));
    r.be.inject({ t: 'call', fromUser: 'u', fromDevice: 'd', callId: 'c', blob: '' } as never);
    await waitFor('refusal processed', () => handled);
    const m2 = await r.e.sendText(r.chatId, 'm2');
    const m3 = await r.e.sendText(r.chatId, 'm3');
    const o1 = await r.e.sendText(other, 'o1');
    await waitFor('other chat is not blocked', () => r.be.received.some((x) => x.clientMsgId === o1));
    await waitFor('all sent', async () => (await r.store.listOutbox()).length === 0, 15_000);
    const ids = r.be.received.filter((x) => x.chatId === r.chatId).map((x) => x.clientMsgId);
    expect(ids).toEqual([m1, m1, m2, m3]); // nothing newer than m1 left before m1 itself was sent again
    // the other chat did not wait for m1's back-off
    const at = (id: string, nth = 0) => r.be.received.map((x, i) => (x.clientMsgId === id ? i : -1)).filter((i) => i >= 0)[nth]!;
    expect(at(o1)).toBeLessThan(at(m1, 1));
    expect((await r.e.loadLatest(r.chatId, 10)).messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    await r.e.stop();
  });
});

describe('chat list, drafts, previews', () => {
  it('orders by newest activity, shows pending previews, persists drafts across restart', async () => {
    const r = await registered();
    await new Promise((x) => setTimeout(x, 4));
    const second = await r.e.createChat('group', 'Second');
    await new Promise((x) => setTimeout(x, 4));
    const third = await r.e.createChat('group', 'Third');
    expect(r.e.listChats().map((c) => c.chatId)).toEqual([third, second, r.chatId]); // creation order, newest first
    await new Promise((x) => setTimeout(x, 5));
    await r.e.sendText(r.chatId, 'bump');
    expect(r.e.listChats().map((c) => c.chatId)).toEqual([r.chatId, third, second]);
    expect(r.e.getChat(r.chatId)!.lastMessage).toMatchObject({ preview: 'bump', outgoing: true, status: 'pending', kind: 'text' });
    expect(r.e.getChat(second)).toMatchObject({ title: 'Second', waitingForJoin: true, kind: 'group', role: 'admin' });

    await r.e.setDraft(second, 'unfinished');
    expect(r.e.getChat(second)!.draft).toBe('unfinished');
    const e2 = await r.restart();
    expect(e2.getChat(second)!.draft).toBe('unfinished');
    expect(e2.listChats()[0]!.chatId).toBe(r.chatId); // order restored from the store
    expect(e2.getChat(r.chatId)!.lastMessage).toMatchObject({ preview: 'bump', status: 'pending' });
    await e2.setDraft(second, '');
    expect(e2.getChat(second)!.draft).toBe('');
    expect(await r.store.listDrafts()).toEqual([]);
  });

  it('subscribe delivers typed change events for the UI', async () => {
    const r = await registered();
    const seen: string[] = [];
    r.e.subscribe((type, payload) => {
      if (type === 'messages') seen.push(`messages:${(payload as { change: string }).change}`);
      if (type === 'chats') seen.push('chats');
    });
    await r.e.start();
    await waitFor('online', () => r.e.connectionState === 'connected');
    await r.e.sendText(r.chatId, 'hi');
    await waitFor('acked', async () => (await r.store.listOutbox()).length === 0);
    expect(seen).toContain('messages:added');
    expect(seen).toContain('messages:updated');
    expect(seen).toContain('chats');
    await r.e.stop();
  });
});
