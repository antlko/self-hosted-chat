// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S25: recovery code (create, wipe, restore on a fresh device, peers keep their verification)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('the whole chain against the real server', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    const aId = a.engine.me.userId;
    const bId = b.engine.me.userId;
    const oldDevice = a.engine.me.deviceId;
    await waitFor('both verified', () => a.chat(chatId).members.find((m) => m.userId === bId)?.trust === 'verified' && b.chat(chatId).members.find((m) => m.userId === aId)?.trust === 'verified');
    await a.engine.sendText(chatId, 'before the restore');
    await waitFor('B got it', async () => (await b.texts(chatId)).includes('before the restore'));

    // create the code on A
    expect(await a.engine.recoveryStatus()).toEqual({ exists: false });
    const { code } = await a.engine.createRecovery();
    expect(code).toMatch(/^([0-9A-Z]{4} ){7}[0-9A-Z]{4}$/);
    expect(await a.engine.recoveryStatus()).toMatchObject({ exists: true });
    expect(server.sql(`select count(*) from recovery_keys where user_id='${aId}'`)).toBe('1');
    expect(server.sql(`select octet_length(blob) from recovery_keys where user_id='${aId}'`)).toBe('166'); // iv(12) + pkcs8(138) + tag(16)

    // A is wiped (device lost): a brand new client with an empty store
    await a.engine.stop();
    const a2 = await makeClient(server, { name: 'A2' });
    await expect(a2.engine.restoreWithCode(code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A'))).rejects.toMatchObject({ code: 'RECOVERY_CODE_INVALID' });
    await a2.engine.restoreWithCode(code);

    // the server accepted exactly this: new active device, old one retired, code spent, a recovery link stored
    const newDevice = a2.engine.me.deviceId;
    expect(newDevice).not.toBe(oldDevice);
    expect(a2.engine.me.userId).toBe(aId);
    expect(server.sql(`select id from devices where user_id='${aId}' and retired_at is null`)).toBe(newDevice);
    expect(server.sql(`select count(*) from devices where id='${oldDevice}' and retired_at is not null`)).toBe('1');
    expect(server.sql(`select count(*) from recovery_keys where user_id='${aId}'`)).toBe('0');
    expect(server.sql(`select count(*) from device_links where user_id='${aId}' and kind='recovery'`)).toBe('1');

    // the restored client connects, and its chat arrives from chat_state with NO history
    await a2.engine.start();
    await waitFor('A2 connected', () => a2.engine.connectionState === 'connected');
    await waitFor('chat from chat_state', () => a2.engine.getChat(chatId));
    expect(a2.chat(chatId).members.find((m) => m.userId === bId)).toBeTruthy();
    expect(await a2.texts(chatId)).toEqual([]);
    expect(a2.chat(chatId).unread).toBe(0);

    // B handled the key change through the verified chain: still verified, nothing blocks, one calm notice
    await waitFor('B adopted the recovery chain', () => b.chat(chatId).moved?.kind === 'recovery');
    expect(b.chat(chatId).blockedBy).toEqual([]);
    expect(b.chat(chatId).members.find((m) => m.userId === aId)).toMatchObject({ trust: 'verified', keyChanged: false });
    expect(b.events.filter((e) => e.type === 'keyChange')).toEqual([]);

    // both directions work again: A2 decides to talk to B (the server's word alone does not make B trusted)
    await waitFor('B is awaiting on A2', () => a2.chat(chatId).members.find((m) => m.userId === bId)?.trust === 'awaiting');
    await a2.engine.acceptMember(chatId, bId);
    await a2.engine.sendText(chatId, 'back from the dead');
    await waitFor('B got the restored device message', async () => (await b.texts(chatId)).includes('back from the dead'));
    await b.engine.sendText(chatId, 'welcome back');
    await waitFor('A2 got B message', async () => (await a2.texts(chatId)).includes('welcome back'));
    expect(await a2.texts(chatId)).not.toContain('before the restore'); // history does not return

    // the code works once
    const c = await makeClient(server, { name: 'C' });
    await expect(c.engine.restoreWithCode(code)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    expect(c.engine.sessionState).toBe('unregistered');
    // and a made-up well-formed code looks the same
    await expect(c.engine.restoreWithCode('0CA2 ADJ7 B1MQ N2WW NPZC ZR7H 0A6X 5XCC')).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });

    // the restored device can create the next code right away
    await a2.engine.createRecovery();
    expect(await a2.engine.recoveryStatus()).toMatchObject({ exists: true });
    await sleep(50);
    await a2.engine.stop();
    await b.engine.stop();
  });
});
