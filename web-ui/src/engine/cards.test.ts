// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import type { MessageBody } from './body';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import type { StoredBatch } from './types';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function setup() {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  await a.installChain();
  const b = await addPeer(e, chatId);
  await b.installChain();
  const ctx = e.internals.ctx;
  const feed = (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(chatId, items);
  const list = async () => (await e.loadLatest(chatId, 500)).messages;
  const stored: StoredBatch[] = [];
  e.events.on('stored', (x) => stored.push(x));
  const deleted: { clientMsgIds: string[]; mediaIds: string[] }[] = [];
  e.events.on('deleted', (x) => deleted.push(x));
  return { e, be, chatId, a, b, ctx, feed, list, stored, deleted };
}

const ID = '123e4567-e89b-42d3-a456-426614174000';
const todo = { v: 1, t: 'todo', title: 'Groceries', items: [{ id: 'a1', text: 'milk' }], shared: true } as const satisfies MessageBody;
const poll = { v: 1, t: 'poll', q: 'Lunch?', opts: ['pizza', 'sushi'], multi: false } as const satisfies MessageBody;
const article = { v: 1, t: 'article', title: 'Notes', md: '# Hi' } as const satisfies MessageBody;
const vnote = { v: 1, t: 'vnote', mediaId: ID, key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), mime: 'video/mp4', size: 1000, duration: 5, side: 480 } as const satisfies MessageBody;
const opOf = (id: string, from: string, at = 5) => ({ v: 1, t: 'todo_op', id, from, at, h: 1, op: 'check', item: 'a1', on: true }) as const satisfies MessageBody;
const voteOf = (id: string, from: string, at = 5) => ({ v: 1, t: 'vote', id, from, at, h: 1, ch: [1] }) as const satisfies MessageBody;

describe('visible card rows (weight 1)', () => {
  it('todo / poll / article / vnote are listed, add one unread each, become the chat-list preview and bump activity', async () => {
    const s = await setup();
    const rows = [todo, poll, article, vnote];
    for (const [i, body] of rows.entries()) {
      await s.feed(await s.a.seal(body, i + 1));
      const c = s.e.getChat(s.chatId)!;
      expect(c.unread, body.t).toBe(i + 1);
      expect(c.lastMessage, body.t).toMatchObject({ kind: body.t, outgoing: false });
    }
    expect(s.e.getChat(s.chatId)!.lastMessage!.preview).toBe('0:05');
    expect((await s.list()).map((m) => m.kind)).toEqual(['todo', 'poll', 'article', 'vnote']);
    expect((await s.list())[0]!.body).toEqual(todo);
    await s.e.stop();
  });

  it('an undecodable card is listed as an (unsupported) unknown row, not hidden, and adds no unread', async () => {
    const s = await setup();
    await s.feed(await s.a.seal({ ...poll, opts: ['only one'] } as never, 1));
    expect((await s.list()).map((m) => m.kind)).toEqual(['unknown']);
    expect(s.e.getChat(s.chatId)!.unread).toBe(0);
    await s.e.stop();
  });

  it('are reactable and deletable by their author only; a delete from another member is ignored', async () => {
    const s = await setup();
    const t = await s.a.seal(todo, 1);
    const p = await s.a.seal(poll, 2);
    const v = await s.a.seal(vnote, 3);
    await s.feed(t, p, v);
    expect(await s.e.setReaction(s.chatId, p.clientMsgId, '👍')).toBe('queued');
    await s.feed(await s.b.seal({ v: 1, t: 'delete', ids: [t.clientMsgId] }, 4));
    expect((await s.list()).find((m) => m.clientMsgId === t.clientMsgId)).toMatchObject({ kind: 'todo', deleted: undefined });
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [t.clientMsgId, v.clientMsgId] }, 5));
    const rows = await s.list();
    expect(rows.find((m) => m.clientMsgId === t.clientMsgId)).toMatchObject({ kind: 'unknown', body: null, deleted: true });
    expect(rows.find((m) => m.clientMsgId === v.clientMsgId)).toMatchObject({ deleted: true });
    expect(rows.find((m) => m.clientMsgId === p.clientMsgId)).toMatchObject({ kind: 'poll' });
    // the round video's media is purged with it
    expect(s.deleted.flatMap((d) => d.mediaIds)).toEqual([ID]);
    expect(s.e.getChat(s.chatId)!.unread).toBe(1); // only the poll is left unread
    await s.e.stop();
  });

  it('an own card is deletable for everyone once sequenced', async () => {
    const s = await setup();
    const id = await s.e.sendTodo(s.chatId, { title: 'Mine', items: [{ id: 'x', text: 'y' }], shared: false });
    await until('acked', async () => (await s.list()).find((m) => m.clientMsgId === id)?.status === 'sent');
    expect(await s.e.deleteMessagesForEveryone(s.chatId, [id])).toEqual([{ clientMsgId: id, outcome: 'deleted' }]);
    await s.e.stop();
  });
});

describe('event rows (todo_op, vote): weight 0 and hidden', () => {
  it('are carried by `stored` and found by findEvent / scanEvents, but never listed, found as messages, unread, previewed or bumping activity', async () => {
    const s = await setup();
    const t = await s.a.seal(todo, 1);
    const pl = await s.a.seal(poll, 2);
    await s.feed(t, pl);
    await s.e.archiveChat(s.chatId);
    const before = { ...s.e.getChat(s.chatId)! };
    const op = await s.b.seal(opOf(t.clientMsgId, s.a.userId), 3);
    const vt = await s.b.seal(voteOf(pl.clientMsgId, s.a.userId), 4);
    await s.feed(op, vt);
    const after = s.e.getChat(s.chatId)!;
    expect(after.unread).toBe(before.unread);
    expect(after.lastMessage).toEqual(before.lastMessage);
    expect(after.lastActivityTs).toBe(before.lastActivityTs);
    expect(after.archived).toBe(true);
    expect((await s.list()).map((m) => m.kind)).toEqual(['todo', 'poll']);
    expect(await s.e.findMessage(s.chatId, op.clientMsgId)).toBeNull();
    expect(await s.e.findEvent(s.chatId, op.clientMsgId)).toMatchObject({ kind: 'todo_op', seq: 3, senderUserId: s.b.userId, state: 'ok', body: opOf(t.clientMsgId, s.a.userId) });
    expect(await s.e.findEvent(s.chatId, t.clientMsgId)).toBeNull(); // not an event row
    const batch = s.stored.flatMap((x) => x.messages).filter((m) => m.seq >= 3);
    expect(batch.map((m) => [m.seq, m.kind])).toEqual([[3, 'todo_op'], [4, 'vote']]);
    const scan = await s.e.scanEvents(s.chatId, 0, 100);
    expect(scan.rows.map((r) => [r.seq, r.kind, r.senderDevice])).toEqual([[3, 'todo_op', s.b.deviceId], [4, 'vote', s.b.deviceId]]);
    expect(scan).toMatchObject({ newest: 4, capped: false });
    await s.e.stop();
  });

  it('scanEvents: only rows above upTo, newest first within the cap, `capped` when older rows were skipped', async () => {
    const s = await setup();
    const t = await s.a.seal(todo, 1);
    await s.feed(t);
    const rows = [];
    for (let i = 2; i <= 600; i++) rows.push(await s.b.seal(opOf(t.clientMsgId, s.a.userId, i), i));
    await s.feed(...rows);
    const all = await s.e.scanEvents(s.chatId, 0, 100_000);
    expect(all.rows).toHaveLength(599);
    expect(all.rows[0]!.seq).toBe(2);
    expect(all.capped).toBe(false);
    const above = await s.e.scanEvents(s.chatId, 590, 100_000);
    expect(above.rows.map((r) => r.seq)).toEqual([591, 592, 593, 594, 595, 596, 597, 598, 599, 600]);
    expect(above.newest).toBe(600);
    const capped = await s.e.scanEvents(s.chatId, 0, 300);
    expect(capped.capped).toBe(true);
    expect(capped.rows.length).toBeGreaterThanOrEqual(300);
    expect(capped.rows.length).toBeLessThan(599);
    expect(capped.rows[capped.rows.length - 1]!.seq).toBe(600);
    expect(await s.e.scanEvents(s.chatId, 600, 100)).toEqual({ rows: [], newest: 0, capped: false });
    await s.e.stop();
  });

  it('cannot be deleted for everyone, for me, or reacted to', async () => {
    const s = await setup();
    const t = await s.a.seal(todo, 1);
    const op = await s.b.seal(opOf(t.clientMsgId, s.a.userId), 2);
    await s.feed(t, op);
    for (const r of await s.e.deleteMessagesForEveryone(s.chatId, [op.clientMsgId])) expect(r.outcome).not.toBe('deleted');
    for (const r of await s.e.deleteMessagesForMe(s.chatId, [op.clientMsgId])) expect(r.outcome).not.toBe('deleted');
    expect(['not-found', 'not-reactable']).toContain(await s.e.setReaction(s.chatId, op.clientMsgId, '👍'));
    expect(await s.e.findEvent(s.chatId, op.clientMsgId)).not.toBeNull();
    await s.e.stop();
  });

  it('a delete-for-everyone aimed at an event row from its own sender is not honoured either (not DELETABLE)', async () => {
    const s = await setup();
    const t = await s.a.seal(todo, 1);
    const op = await s.b.seal(opOf(t.clientMsgId, s.a.userId), 2);
    await s.feed(t, op, await s.b.seal({ v: 1, t: 'delete', ids: [op.clientMsgId] }, 3));
    expect((await s.e.findEvent(s.chatId, op.clientMsgId))!.kind).toBe('todo_op');
    await s.e.stop();
  });

  it('a malformed event that asked for h:1 and a future kind with h:1 are hidden weight-0 unknowns; one without h:1 is listed', async () => {
    const s = await setup();
    await s.feed(
      await s.a.seal({ ...opOf(ID, s.a.userId), op: 'nope' } as never, 1),
      await s.a.seal({ v: 1, t: 'future', h: 1, x: 1 } as never, 2),
      await s.a.seal({ v: 1, t: 'future', x: 1 } as never, 3),
      await s.a.seal('visible', 4),
    );
    expect((await s.list()).map((m) => [m.seq, m.kind])).toEqual([[3, 'unknown'], [4, 'text']]);
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    expect(await s.e.findMessage(s.chatId, (await s.stored[0]!.messages[0]!.clientMsgId))).toBeNull();
    await s.e.stop();
  });
});

describe('sending cards (public facade)', () => {
  it('sendTodo / sendPoll / sendArticle queue visible rows; sendTodoOp / sendVote queue hidden ones and stay out of the list', async () => {
    const s = await setup();
    const t = await s.e.sendTodo(s.chatId, { title: '', items: [{ id: 'a', text: 'x' }], shared: true });
    const p = await s.e.sendPoll(s.chatId, { q: 'Q', opts: ['a', 'b'], multi: true });
    const r = await s.e.sendArticle(s.chatId, { title: 'T', md: 'body' });
    await until('acked', async () => (await s.list()).filter((m) => m.status === 'sent').length === 3);
    expect((await s.list()).map((m) => [m.clientMsgId, m.kind])).toEqual([[t, 'todo'], [p, 'poll'], [r, 'article']]);
    const op = await s.e.sendTodoOp(s.chatId, { id: t, from: s.e.me.userId, at: 1, op: 'check', item: 'a', on: true });
    const vt = await s.e.sendVote(s.chatId, { id: p, from: s.e.me.userId, at: 1, ch: [0, 1] });
    const end = await s.e.sendVote(s.chatId, { id: p, from: s.e.me.userId, at: 2, end: true });
    expect((await s.list()).map((m) => m.kind)).toEqual(['todo', 'poll', 'article']); // outbox rows of events are hidden too
    await until('events acked', async () => (await s.e.findEvent(s.chatId, op))?.seq != null && (await s.e.findEvent(s.chatId, vt))?.seq != null && (await s.e.findEvent(s.chatId, end))?.seq != null);
    expect(await s.e.findEvent(s.chatId, end)).toMatchObject({ kind: 'vote', outgoing: true, body: { t: 'vote', end: true, h: 1 } });
    expect(s.e.getChat(s.chatId)!.lastMessage).toMatchObject({ kind: 'article' });
    await s.e.stop();
  });

  it('refuses bodies a receiver would refuse or silently change', async () => {
    const s = await setup();
    const rej = async (p: Promise<unknown>, code: string) => expect(await p.then(() => 'ok', (e: { code?: string }) => e.code)).toBe(code);
    await rej(s.e.sendTodo(s.chatId, { title: '', items: [], shared: true }), 'BAD_ARGUMENT');
    await rej(s.e.sendTodo(s.chatId, { title: '', items: [{ id: 'A!', text: 'x' }], shared: true }), 'BAD_ARGUMENT');
    await rej(s.e.sendTodo(s.chatId, { title: '', items: [{ id: 'a', text: 'x' }], shared: true }, { reply: { id: 'bad', from: 'x' } }), 'BAD_ARGUMENT');
    await rej(s.e.sendPoll(s.chatId, { q: 'Q', opts: ['only'], multi: false }), 'BAD_ARGUMENT');
    await rej(s.e.sendPoll(s.chatId, { q: 'Q', opts: ['a', 'b'], multi: false }, { fwd: { name: 'Eve' } } as never), 'BAD_ARGUMENT'); // polls are not forwardable
    await rej(s.e.sendArticle(s.chatId, { title: 'T', md: 'é'.repeat(40_000) }), 'MESSAGE_TOO_LARGE');
    await rej(s.e.sendArticle(s.chatId, { title: '', md: 'x' }), 'BAD_ARGUMENT');
    await rej(s.e.sendTodoOp(s.chatId, { id: 'nope', from: 'u', at: 1, op: 'check', item: 'a', on: true }), 'BAD_ARGUMENT');
    await rej(s.e.sendVote(s.chatId, { id: ID, from: 'u', at: 1, ch: [1, 1] }), 'BAD_ARGUMENT');
    expect(await s.list()).toEqual([]);
    // a forwarded checklist carries the header; a reply is kept
    await s.e.sendTodo(s.chatId, { title: 'F', items: [{ id: 'a', text: 'x' }], shared: false }, { fwd: { name: 'Eve' }, reply: { id: ID, from: s.a.userId } });
    expect((await s.list())[0]!.body).toMatchObject({ t: 'todo', fwd: { name: 'Eve' }, reply: { id: ID } });
    await s.e.stop();
  });
});
