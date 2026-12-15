// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Client, type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';

/**
 * Regression: a freshly joined group member sends several messages back-to-back (no waiting for acks).
 * Every other member must receive all of them, once, in order, with no 'failed' / 'pending-decrypt' rows.
 */
describe.skipIf(!!skipReason())('S31: burst of sends from a freshly joined group member', () => {
  let server: ServerHandle;
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server?.stop();
  });

  /** A (admin) and B are in the group; C is onboarded and started but nothing is awaited afterwards. */
  async function setup(): Promise<{ a: Client; b: Client; c: Client; chatId: string }> {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await waitFor('A sees B', () => a.chat(chatId).members.find((m) => m.userId === b.engine.me.userId)?.trust === 'verified');
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    return { a, b, c, chatId };
  }

  const incoming = async (cl: Client, chatId: string, from: Client) =>
    (await cl.messages(chatId)).filter((m) => m.senderUserId === from.engine.me.userId && m.kind === 'text');
  const labels = (n: number, p = 'm') => Array.from({ length: n }, (_, i) => `${p}${i}`);

  async function expectAll(cl: Client, chatId: string, from: Client, want: string[]) {
    await waitFor(`${cl.name} has ${want.length} texts from ${from.name}`, async () => (await incoming(cl, chatId, from)).filter((m) => m.state === 'ok').length >= want.length, 40_000);
    const rows = await incoming(cl, chatId, from);
    expect(rows.map((m) => m.state), `${cl.name} states`).toEqual(want.map(() => 'ok'));
    expect(rows.map((m) => (m.body as { text: string }).text), `${cl.name} order`).toEqual(want);
    expect(new Set(rows.map((m) => m.seq)).size, `${cl.name} unique seq`).toBe(want.length);
    const seqs = rows.map((m) => m.seq!);
    expect(seqs, `${cl.name} seq ascending`).toEqual([...seqs].sort((x, y) => x - y));
  }
  /**
   * No failed / undecryptable rows. `onlyOwn`: look at the viewer's own sends only. A joiner can be handed one message another member sealed BEFORE it
   * joined (sequenced between the join and the inviter's member_add); it cannot be read by design; it is stored as a hidden PREDATES_JOIN row (see s32). That race is not what this file tests.
   */
  const noBad = async (cl: Client, chatId: string, onlyOwn = false) => {
    const bad = (await cl.messages(chatId)).filter((m) => (!onlyOwn || m.outgoing) && (m.state === 'failed' || m.state === 'pending-decrypt' || m.status === 'failed'));
    expect(bad.map((m) => `${m.seq}/${m.kind}/${m.state}/${m.reason ?? ''}`), `${cl.name} bad rows`).toEqual([]);
  };

  it('8 plain sendText calls right after joining, no awaiting', async () => {
    const { a, b, c, chatId } = await setup();
    const want = labels(8);
    const ids = want.map((t) => c.engine.sendText(chatId, t)); // not awaited one by one
    await Promise.all(ids);
    for (const cl of [a, b]) await expectAll(cl, chatId, c, want);
    await waitFor('C rows acked', async () => (await c.messages(chatId)).filter((m) => m.outgoing && m.kind === 'text').every((m) => m.seq != null), 40_000);
    for (const cl of [a, b, c]) await noBad(cl, chatId, cl === c);
    for (const cl of [a, b, c]) await cl.engine.stop();
  });

  it('a profile push followed by 8 sendText calls', async () => {
    const { a, b, c, chatId } = await setup();
    const want = labels(8);
    const prof = c.engine.setProfile({ name: 'Carol 2' });
    const ids = want.map((t) => c.engine.sendText(chatId, t));
    await Promise.all([prof, ...ids]);
    for (const cl of [a, b]) await expectAll(cl, chatId, c, want);
    for (const cl of [a, b, c]) await noBad(cl, chatId, cl === c);
    for (const cl of [a, b, c]) await cl.engine.stop();
  });

  it('bursty hidden rows (card ops, votes) mixed with texts', async () => {
    const { a, b, c, chatId } = await setup();
    const aId = a.engine.me.userId;
    const todoId = await a.engine.sendTodo(chatId, { title: 'T', items: [{ id: 'k', text: 'x' }], shared: true });
    const pollId = await a.engine.sendPoll(chatId, { q: 'Q?', opts: ['y', 'n'], multi: false });
    const at = Date.now();
    const sends: Promise<string>[] = [];
    const want: string[] = [];
    for (let i = 0; i < 4; i++) {
      want.push(`t${i}`);
      sends.push(c.engine.sendText(chatId, `t${i}`));
      sends.push(c.engine.sendVote(chatId, { id: pollId, from: aId, at: at + i, ch: [i % 2] }));
      sends.push(c.engine.sendTodoOp(chatId, { id: todoId, from: aId, at: at + i, op: 'check', item: 'k', on: i % 2 === 0 }));
    }
    const ids = await Promise.all(sends);
    for (const cl of [a, b]) {
      await waitFor(`${cl.name} has all ${ids.length} events`, async () => {
        for (const id of ids) if ((await cl.engine.findEvent(chatId, id))?.seq == null && (await cl.messages(chatId)).find((m) => m.clientMsgId === id)?.seq == null) return false;
        return true;
      }, 40_000);
      await expectAll(cl, chatId, c, want);
      await noBad(cl, chatId);
    }
    for (const cl of [a, b, c]) await cl.engine.stop();
  });

  it('B reconnects (duplicate delivery) in the middle of C\'s burst', async () => {
    const { a, b, c, chatId } = await setup();
    const want = labels(10);
    const first = want.slice(0, 5).map((t) => c.engine.sendText(chatId, t));
    await Promise.all(first);
    await waitFor('B has the first one', async () => (await incoming(b, chatId, c)).length >= 1, 30_000);
    b.net.goOffline();
    const rest = want.slice(5).map((t) => c.engine.sendText(chatId, t));
    await Promise.all(rest);
    b.net.goOnline();
    for (const cl of [a, b]) await expectAll(cl, chatId, c, want);
    for (const cl of [a, b, c]) await noBad(cl, chatId, cl === c);
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
