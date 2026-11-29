// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S19: presence (online / last seen) and active invite links against the real server', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('direct peers see online -> offline with a minute-precision last seen; hiding is reciprocal; group co-members and strangers see nothing', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' }); // group-only co-member of A
    const d = await makeClient(server, { name: 'D' }); // joins through C: knows A at most never
    await pair(server, a, b); // direct A<->B
    const team = await a.engine.createChat('group', 'Team');
    const gi = await a.engine.createInvite(team);
    await c.engine.onboard({ inviteCode: gi.code, displayName: 'C' });
    await c.engine.start();
    const cg = await c.engine.createChat('group', 'Side');
    const ci = await c.engine.createInvite(cg);
    await d.engine.onboard({ inviteCode: ci.code, displayName: 'D' });
    await d.engine.start();
    const A = a.engine.me.userId;
    const B = b.engine.me.userId;
    await waitFor('all connected', () => [a, b, c, d].every((x) => x.engine.connectionState === 'connected'));

    // B sees A online (and A sees B)
    await waitFor('B sees A online', () => b.engine.presenceOf(A)?.online === true);
    await waitFor('A sees B online', () => a.engine.presenceOf(B)?.online === true);
    // the group-only co-member and the stranger never see A, neither through REST nor frames
    expect(await c.engine.getPresence()).toEqual([]);
    expect(await d.engine.getPresence()).toEqual([]);
    expect(c.engine.presenceOf(A)).toBeUndefined();
    expect(d.engine.presenceOf(A)).toBeUndefined();
    expect(c.net.inbound.filter((f) => f.t === 'presence')).toEqual([]);
    expect(d.net.inbound.filter((f) => f.t === 'presence')).toEqual([]);

    // A goes offline: B sees it after the server's debounce, with a last seen at minute precision
    await a.engine.stop();
    const off = await waitFor('B sees A offline', () => {
      const p = b.engine.presenceOf(A);
      return p && !p.online ? p : undefined;
    }, 30_000);
    expect(off.lastSeenAt).not.toBeNull();
    expect(off.lastSeenAt! % 60_000).toBe(0);
    expect(Math.abs(Date.now() - off.lastSeenAt!)).toBeLessThan(5 * 60_000);
    expect(c.net.inbound.filter((f) => f.t === 'presence')).toEqual([]);

    // A comes back
    await a.engine.start();
    await waitFor('B sees A online again', () => b.engine.presenceOf(A)?.online === true);

    // A hides: B is told to show nothing, and A learns nothing about B any more
    await a.engine.setShowPresence(false);
    await waitFor('B shows nothing for A', () => {
      const p = b.engine.presenceOf(A);
      return p && !p.online && p.lastSeenAt === null;
    });
    expect(a.engine.presenceOf(B)).toBeUndefined();
    expect(await a.engine.getPresence()).toEqual([]);
    expect(await b.engine.getPresence()).toEqual([]); // A is omitted for B
    expect(server.sql(`select show_presence from users where id='${A}'`)).toBe('f');
    // while A hides, B going offline and online again is not reported to A
    const seenByA = a.net.inbound.filter((f) => f.t === 'presence').length;
    await b.engine.stop();
    await b.engine.start();
    await waitFor('B back', () => b.engine.connectionState === 'connected');
    await new Promise((r) => setTimeout(r, 7000)); // longer than the server's offline debounce
    expect(a.net.inbound.filter((f) => f.t === 'presence').length).toBe(seenByA);
    expect(a.engine.presenceOf(B)).toBeUndefined();

    // A shows again: both directions come back
    await a.engine.setShowPresence(true);
    await waitFor('B sees A again', () => b.engine.presenceOf(A)?.online === true);
    await waitFor('A sees B again', () => a.engine.presenceOf(B)?.online === true);
    expect(await a.engine.getShowPresence()).toBe(true);
  });

  it('active invite links: listed with the stored link, deleted on the server and locally, and the deleted link stops working', async () => {
    // own server: the shared one already has an admin from the first test
    const s2 = await startServer();
    try {
      const a2 = await makeClient(s2, { name: 'IA2' });
      const f2 = await makeClient(s2, { name: 'IF2' });
      await a2.engine.onboard({ setupToken: s2.setupToken, displayName: 'Admin' });
      await a2.engine.start();
      const chat = await a2.engine.createChat('direct');
      const inv = await a2.engine.createInvite(chat);
      const reg = await a2.engine.createRegistrationInvite({ maxUses: 2 });
      const list = await a2.engine.listInvites();
      expect(list.map((i) => i.kind).sort()).toEqual(['chat', 'registration']);
      expect(list.find((i) => i.kind === 'chat')).toMatchObject({ chatId: chat, maxUses: 1, uses: 0, code: inv.code });
      expect(list.find((i) => i.kind === 'registration')).toMatchObject({ maxUses: 2, code: reg.code });
      const ttl = Number(s2.sql(`select round(extract(epoch from expires_at - created_at)) from invites where kind='chat'`));
      expect(ttl).toBe(30 * 24 * 3600);
      // another account never sees these
      expect(await (async () => { await f2.engine.onboard({ inviteCode: reg.code, displayName: 'F' }); return f2.engine.listInvites(); })()).toEqual([]);

      await a2.engine.revokeInvite(inv.inviteId);
      expect((await a2.engine.listInvites()).map((i) => i.kind)).toEqual(['registration']);
      expect(await a2.store.listSecretKeys('link:')).toHaveLength(1);
      // the deleted link no longer works in a fresh client
      const late = await makeClient(s2, { name: 'late' });
      await expect(late.engine.previewInvite(inv.code)).rejects.toMatchObject({ code: 'INVITE_INVALID' });
      // deleting again (already gone) is not an error
      await a2.engine.revokeInvite(inv.inviteId);
      // leaving the chat revokes the invites for it on the server; the registration link stays
      const g = await a2.engine.createChat('group', 'G');
      await a2.engine.createInvite(g);
      expect(await a2.engine.listInvites()).toHaveLength(2);
      await a2.engine.leaveChat(g);
      expect((await a2.engine.listInvites()).map((i) => i.kind)).toEqual(['registration']);
      expect(await a2.store.listSecretKeys('link:')).toHaveLength(1);
    } finally {
      await s2.stop();
    }
  });
});
