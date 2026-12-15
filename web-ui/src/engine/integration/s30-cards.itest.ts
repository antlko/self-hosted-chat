// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRow, EMPTY, type EventBody, type EventRow, type State, type Target } from '../../features/cards/model';
import { derivePoll } from '../../features/cards/model-poll';
import { deriveTodo } from '../../features/cards/model-todo';
import type { PollBody, TodoBody } from '../body';
import { type Client, type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S30: checklist and poll events over a real server (ADR-015)', () => {
  let server: ServerHandle; // one fresh server per test: the setup token registers only one first user
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server?.stop();
  });

  async function group(): Promise<{ a: Client; b: Client; c: Client; chatId: string }> {
    const a = await makeClient(server, { name: 'CA' });
    const b = await makeClient(server, { name: 'CB' });
    const c = await makeClient(server, { name: 'CC' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    const trust = (x: Client, o: Client) => x.chat(chatId).members.find((m) => m.userId === o.engine.me.userId)?.trust;
    await waitFor('A verifies B and C', () => trust(a, b) === 'verified' && trust(a, c) === 'verified');
    await waitFor('B/C see each other', () => !!trust(b, c) && !!trust(c, b) && trust(b, c) !== 'unverified' && trust(c, b) !== 'unverified', 30_000);
    return { a, b, c, chatId };
  }

  /** What a receiver does with the stored rows: resolve the target, authorize, fold (features/cards/model.ts, no engine globals). */
  async function foldAs(viewer: Client, chatId: string, targets: Target[]): Promise<State> {
    const { rows } = await viewer.engine.scanEvents(chatId, 0, 2000);
    let s = EMPTY;
    for (const r of rows) {
      const body = r.body as EventBody;
      const t = targets.find((x) => x.id === body.id) ?? null;
      const row: EventRow = { seq: r.seq as number, sender: r.senderUserId, device: r.senderDevice, ts: r.ts, body };
      s = applyRow(s, row, t, Date.now());
    }
    return s;
  }
  /** Sends one event and waits until the server sequenced it: the rows go out one after the other (see the note in the report on rapid group sends). */
  const sent = async (c: Client, chatId: string, id: Promise<string>): Promise<string> => {
    const cm = await id;
    await waitFor('own event sequenced', async () => (await c.engine.findEvent(chatId, cm))?.seq != null, 30_000);
    return cm;
  };
  const seqOf = async (c: Client, chatId: string, id: string) => (await c.messages(chatId)).find((m) => m.clientMsgId === id)?.seq != null;

  it('a forged `set` and a forged `end` from a third member reach everybody as authentic rows but change nothing', async () => {
    const { a, b, c, chatId } = await group();
    const aId = a.engine.me.userId;
    const todoId = await a.engine.sendTodo(chatId, { title: 'Plan', items: [{ id: 'one', text: 'first' }, { id: 'two', text: 'second' }], shared: false });
    const pollId = await a.engine.sendPoll(chatId, { q: 'Pizza?', opts: ['yes', 'no'], multi: false });
    for (const cl of [a, b, c]) {
      await waitFor(`${cl.name} has the cards`, async () => (await seqOf(cl, chatId, todoId)) && (await seqOf(cl, chatId, pollId)), 30_000);
    }
    const todoBody = (await b.messages(chatId)).find((m) => m.clientMsgId === todoId)!.body as TodoBody;
    const pollBody = (await b.messages(chatId)).find((m) => m.clientMsgId === pollId)!.body as PollBody;
    const todoT: Target = { id: todoId, kind: 'todo', author: aId, body: todoBody };
    const pollT: Target = { id: pollId, kind: 'poll', author: aId, body: pollBody };

    // C's first messages after joining (profile pushes) race with each other on this stack; let them settle before the events are sent
    const warm = await c.engine.sendText(chatId, 'hello');
    for (const cl of [a, b]) await waitFor(`${cl.name} has the warm-up text`, async () => (await cl.messages(chatId)).find((m) => m.clientMsgId === warm)?.seq != null, 30_000);
    await waitFor('C is idle', async () => (await c.messages(chatId)).every((m) => m.seq != null), 30_000);

    const at = Date.now();
    // C is not the author: a forged set (shared or not) and a forged end; B votes legitimately; A ticks and closes for real
    const forgedSet = await sent(c, chatId, c.engine.sendTodoOp(chatId, { id: todoId, from: aId, at, op: 'set', title: 'HACKED', items: [{ id: 'evil', text: 'gotcha' }] }));
    const forgedCheck = await sent(c, chatId, c.engine.sendTodoOp(chatId, { id: todoId, from: aId, at: at + 1, op: 'check', item: 'two', on: true })); // not shared: C may not tick
    const forgedEnd = await sent(c, chatId, c.engine.sendVote(chatId, { id: pollId, from: aId, at: at + 2, end: true }));
    const bVote = await sent(b, chatId, b.engine.sendVote(chatId, { id: pollId, from: aId, at: at + 3, ch: [1] }));
    const aTick = await sent(a, chatId, a.engine.sendTodoOp(chatId, { id: todoId, from: aId, at: at + 4, op: 'check', item: 'one', on: true }));
    for (const cl of [a, b, c]) {
      await waitFor(`${cl.name} has every event row`, async () => {
        const missing: string[] = [];
        for (const [n, id] of Object.entries({ forgedSet, forgedCheck, forgedEnd, bVote, aTick })) if ((await cl.engine.findEvent(chatId, id))?.seq == null) missing.push(n);
        if (missing.length) throw new Error(`missing ${missing.join(',')}`);
        return true;
      }, 30_000);
    }
    // hidden: no event row in anybody's list, no unread from them
    for (const cl of [a, b, c]) expect((await cl.messages(chatId)).filter((m) => m.kind === 'todo_op' || m.kind === 'vote').map((m) => `${cl.name}:${m.kind}/${m.state}/${m.reason ?? ''}/${m.seq}/from ${m.senderUserId === c.engine.me.userId ? 'C' : m.senderUserId === b.engine.me.userId ? 'B' : 'A'}/${[forgedSet, forgedCheck, forgedEnd, bVote, aTick].indexOf(m.clientMsgId)}`)).toEqual([]);
    // the authenticated sender of each event row is the real sender (the forged ones say `from: A` in the body only)
    const rowsOnA = (await a.engine.scanEvents(chatId, 0, 2000)).rows;
    expect(rowsOnA.find((r) => r.clientMsgId === forgedSet)!.senderUserId).toBe(c.engine.me.userId);
    expect(rowsOnA.find((r) => r.clientMsgId === bVote)!.senderUserId).toBe(b.engine.me.userId);

    for (const viewer of [a, b, c]) {
      const s = await foldAs(viewer, chatId, [todoT, pollT]);
      const todo = deriveTodo(s.cards.get(todoId), todoBody);
      expect(todo, `${viewer.name} checklist`).toMatchObject({ title: 'Plan', total: 2, done: 1 });
      expect(todo.items.map((i) => [i.id, i.checked])).toEqual([['one', true], ['two', false]]);
      const p = derivePoll(s.cards.get(pollId), pollBody);
      expect(p, `${viewer.name} poll`).toMatchObject({ closed: false, voters: 1 });
      expect(p.opts.map((o) => o.count)).toEqual([0, 1]);
    }

    // the author really closes: a vote sequenced after the close is ignored on every device
    const close = await sent(a, chatId, a.engine.sendVote(chatId, { id: pollId, from: aId, at: at + 5, end: true }));
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has the close`, async () => (await cl.engine.findEvent(chatId, close))?.seq != null, 30_000);
    const late = await sent(c, chatId, c.engine.sendVote(chatId, { id: pollId, from: aId, at: at + 6, ch: [0] }));
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has the late vote`, async () => (await cl.engine.findEvent(chatId, late))?.seq != null, 30_000);
    for (const viewer of [a, b, c]) {
      const p = derivePoll((await foldAs(viewer, chatId, [todoT, pollT])).cards.get(pollId), pollBody);
      expect(p, viewer.name).toMatchObject({ closed: true, voters: 1 });
      expect(p.opts.map((o) => o.count)).toEqual([0, 1]);
    }
    // a shared checklist lets C tick: same wire, different rule
    const shared = await a.engine.sendTodo(chatId, { title: 'Shared', items: [{ id: 'k', text: 'x' }], shared: true });
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has the shared list`, () => seqOf(cl, chatId, shared), 30_000);
    const sharedBody = (await b.messages(chatId)).find((m) => m.clientMsgId === shared)!.body as TodoBody;
    const tick = await sent(c, chatId, c.engine.sendTodoOp(chatId, { id: shared, from: aId, at: at + 7, op: 'check', item: 'k', on: true }));
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has the tick`, async () => (await cl.engine.findEvent(chatId, tick))?.seq != null, 30_000);
    for (const viewer of [a, b, c]) {
      const s = await foldAs(viewer, chatId, [todoT, pollT, { id: shared, kind: 'todo', author: aId, body: sharedBody }]);
      expect(deriveTodo(s.cards.get(shared), sharedBody).items[0], viewer.name).toMatchObject({ checked: true, by: c.engine.me.userId });
    }
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
