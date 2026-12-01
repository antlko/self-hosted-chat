// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeQr, generateEphemeral } from '../../crypto/move';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';
import { b64 } from '../util';

describe.skipIf(!!skipReason())('S26: move the account to a new device by QR (real server)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('A moves to A2: the comparison codes agree, state moves, B keeps its verification, messages flow both ways, the old phone is retired', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    const aId = a.engine.me.userId;
    const bId = b.engine.me.userId;
    const oldDevice = a.engine.me.deviceId;
    await waitFor('both verified', () => a.chat(chatId).members.find((m) => m.userId === bId)?.trust === 'verified' && b.chat(chatId).members.find((m) => m.userId === aId)?.trust === 'verified');
    await a.engine.sendText(chatId, 'before the move');
    await waitFor('B got it', async () => (await b.texts(chatId)).includes('before the move'));
    await b.engine.sendText(chatId, 'B before the move');
    await waitFor('A got it', async () => (await a.texts(chatId)).includes('B before the move'));
    await waitFor('A idle', () => a.chat(chatId).members.length === 2);

    // B queues a message offline: sealed with B's CURRENT sender chain, the one A holds (and A2 must be able to read after the move)
    b.net.goOffline();
    await waitFor('B offline', () => b.engine.connectionState !== 'connected');
    await b.engine.sendText(chatId, 'sealed with the old chain');

    // the new phone shows its code; the old phone scans it
    const a2 = await makeClient(server, { name: 'A2' });
    const inn = await a2.engine.moveIn();
    expect(inn.state.phase).toBe('qr');
    expect(inn.state.qr).toMatch(new RegExp(`^${server.origin}/m#`));
    expect(server.sql(`select state from move_sessions`)).toBe('open');
    const out = await a.engine.moveOut();
    await waitFor('the old phone is ready', () => {
      const r = out.readiness();
      return r.online && r.caughtUp && r.outboxEmpty;
    });
    await out.start();
    await out.offer(inn.state.qr!);
    expect(server.sql(`select state from move_sessions`)).toBe('offered');
    await waitFor('the new phone shows the code', () => inn.state.phase === 'compare');
    // both phones computed the same six digits (the human compares them)
    expect(out.state.sas).toMatch(/^\d{6}$/);
    expect(inn.state.sas).toBe(out.state.sas);
    // nothing is answered or committed on a display alone
    await sleep(300);
    expect(server.sql(`select state from move_sessions`)).toBe('offered');
    await out.confirm({ lang: 'uk' });
    await sleep(300);
    expect(server.sql(`select state from move_sessions`)).toBe('offered'); // the new phone has not tapped yet: no answer
    await inn.confirm();
    await waitFor('the old phone committed', () => out.state.phase === 'moved');
    await waitFor('the new phone read the package', () => inn.state.phase === 'confirm');

    // the server: new device active, old retired, one move link, the rendezvous consumed
    const newDevice = a2.engine.me.deviceId;
    expect(newDevice).not.toBe(oldDevice);
    expect(a2.engine.me.userId).toBe(aId);
    expect(server.sql(`select id from devices where user_id='${aId}' and retired_at is null`)).toBe(newDevice);
    expect(server.sql(`select count(*) from devices where id='${oldDevice}' and retired_at is not null`)).toBe('1');
    expect(server.sql(`select count(*) from device_links where user_id='${aId}' and kind='move'`)).toBe('1');
    expect(server.sql(`select count(*) from move_sessions`)).toBe('0'); // the single package read deleted the row (a second read has nothing to read)
    // nothing was imported before the user said "continue"
    expect(a2.engine.listChats()).toEqual([]);
    expect(inn.state.name).toBe('Alice');

    await inn.accept();
    expect(inn.state).toMatchObject({ phase: 'done', imported: true, prefs: { lang: 'uk' } });
    await a2.engine.start();
    await waitFor('A2 connected', () => a2.engine.connectionState === 'connected');

    // A2 sees the chat and the contact as the old phone had them; the history stays behind
    const mine = a2.chat(chatId);
    expect(mine.members.find((m) => m.userId === bId)).toMatchObject({ trust: 'verified' });
    expect(mine.unread).toBe(0);
    expect(await a2.texts(chatId)).not.toContain('before the move');
    expect(await a2.texts(chatId)).not.toContain('B before the move');

    // B comes back: it keeps `verified`, sees the move notice, never a key-change event or a blocking warning
    b.net.goOnline();
    b.env.fireOnline();
    await waitFor('B adopted the move chain', () => b.chat(chatId).moved?.kind === 'move');
    expect(b.chat(chatId).blockedBy).toEqual([]);
    expect(b.chat(chatId).members.find((m) => m.userId === aId)).toMatchObject({ trust: 'verified', keyChanged: false });
    expect(b.events.filter((e) => e.type === 'keyChange')).toEqual([]);

    // the message B sealed with the OLD chain before the move opens on A2 through the chain that moved
    await waitFor('A2 reads the in-flight message', async () => (await a2.texts(chatId)).includes('sealed with the old chain'));

    // both directions work after the move (fresh sender keys on both sides)
    await a2.engine.sendText(chatId, 'hello from the new phone');
    await waitFor('B got the new phone message', async () => (await b.texts(chatId)).includes('hello from the new phone'));
    await b.engine.sendText(chatId, 'welcome to the new phone');
    await waitFor('A2 got B message', async () => (await a2.texts(chatId)).includes('welcome to the new phone'));

    // the old phone: its next start is refused as "moved", and the erase leaves nothing
    await a.engine.stop();
    const reborn = await makeClient(server, { name: 'A-old', store: a.store, net: a.net });
    await reborn.engine.start();
    await waitFor('device_retired -> moved', () => reborn.engine.accountGone === 'moved');
    await reborn.engine.logoutAndWipe();
    expect(await a.store.listChats()).toEqual([]);
    expect(await a.store.getMeta('device')).toBeUndefined();

    await a2.engine.stop();
    await b.engine.stop();
  });

  it('an attacker who offers first cannot finish: the real phone is told "busy", the new phone refuses on "differ", no answer exists and the rid is gone', async () => {
    const server = await startServer(); // its own server: the setup token works once
    const a = await makeClient(server, { name: 'A3' });
    const b = await makeClient(server, { name: 'B3' }); // the third account: an ordinary user of the same server who saw the QR
    const chatId = await pair(server, a, b);
    void chatId;
    const a2 = await makeClient(server, { name: 'A4' });
    const inn = await a2.engine.moveIn();
    const qrText = inn.state.qr!;
    const qr = (await decodeQr(qrText))!;
    const rid = b64(qr.rid);

    // the attacker offers first, with an E_old of its own
    const evil = await generateEphemeral();
    const res = await b.net.fetch(`${server.url}/api/move/${rid}/offer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eOld: b64(evil.publicRaw) }) });
    expect(res.status).toBe(200);
    expect(server.sql(`select state from move_sessions`)).toBe('offered');

    // the real old phone is turned away
    const out = await a.engine.moveOut();
    await waitFor('ready', () => out.readiness().caughtUp);
    await out.start();
    await expect(out.offer(qrText)).rejects.toMatchObject({ code: 'MOVE_FAILED', data: { reason: 'busy' } });
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'busy' });

    // the new phone shows a code (the attacker's session) that the real old phone cannot show: the person presses "differ"
    await waitFor('the new phone shows a code', () => inn.state.phase === 'compare');
    expect(inn.state.sas).toMatch(/^\d{6}$/);
    expect(await inn.cancel()).toBe('wiped');

    // no answer was ever published; the rendezvous is gone; the attacker cannot commit anything
    expect(server.sql(`select count(*) from move_sessions`)).toBe('0');
    const commit = await b.net.fetch(`${server.url}/api/move/${rid}/commit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(commit.status).toBe(404);
    expect(a2.engine.sessionState).toBe('unregistered');
    expect(server.sql(`select count(*) from devices where user_id='${a.engine.me.userId}' and retired_at is not null`)).toBe('0');
    await a.engine.stop();
    await b.engine.stop();
    await server.stop();
  });
});
