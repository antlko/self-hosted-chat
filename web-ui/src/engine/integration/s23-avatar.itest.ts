// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, startServer, skipReason, waitFor } from './harness';

/** A syntactically valid JPEG shell (SOI, APP0, payload, EOI): the engine validates the wire format, not the pixels. */
const jpeg = (tag: string): string => btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, ...[...tag].map((c) => c.charCodeAt(0)), 0xff, 0xd9));

describe.skipIf(!!skipReason())('S23: profile photo end to end', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('name + avatar reach the peer; an old-format profile keeps the avatar; a hostile avatar is dropped but the name applies; "" removes it; the server only sees ciphertext', async () => {
    const a = await makeClient(server, { name: 'Ann' });
    const b = await makeClient(server, { name: 'Bob' });
    const chatId = await pair(server, a, b);
    await waitFor('verified', () => b.chat(chatId).members.some((m) => m.trust === 'verified'));
    const peerOf = (c: typeof a) => c.chat(chatId).members.find((m) => !m.self)!;

    const A1 = jpeg('SECRET-AVATAR-' + 'q'.repeat(30));
    await a.engine.setProfile({ name: 'Ann Lee', avatar: A1 });
    await waitFor('B sees name+avatar', () => peerOf(b).name === 'Ann Lee' && peerOf(b).avatar === A1);
    expect(b.chat(chatId).avatar).toBe(A1); // direct chat: ChatSummary carries the peer photo
    expect(await a.engine.getProfile()).toEqual({ name: 'Ann Lee', avatar: A1 });

    // old-format sender (no avatar field): the name changes, the photo stays
    await a.engine.enqueueBody(chatId, { v: 1, t: 'profile', name: 'Ann Old' });
    await waitFor('old format name', () => peerOf(b).name === 'Ann Old');
    expect(peerOf(b).avatar).toBe(A1);

    // hostile avatars (SVG, data: URL, oversize) are dropped while the name still applies
    await a.engine.enqueueBody(chatId, { v: 1, t: 'profile', name: 'Ann Evil', avatar: btoa('<svg onload=alert(1)>') } as never);
    await waitFor('hostile 1', () => peerOf(b).name === 'Ann Evil');
    await a.engine.enqueueBody(chatId, { v: 1, t: 'profile', name: 'Ann Evil2', avatar: 'data:image/jpeg;base64,' + A1 } as never);
    await waitFor('hostile 2', () => peerOf(b).name === 'Ann Evil2');
    await a.engine.enqueueBody(chatId, { v: 1, t: 'profile', name: 'Ann Evil3', avatar: 'A'.repeat(30_000) } as never);
    await waitFor('hostile 3', () => peerOf(b).name === 'Ann Evil3');
    expect(peerOf(b).avatar).toBe(A1);

    // a rename through the public API re-sends the stored photo; removal propagates
    await a.engine.setProfile({ name: 'Ann Lee' });
    await waitFor('rename keeps photo', () => peerOf(b).name === 'Ann Lee' && peerOf(b).avatar === A1);
    await a.engine.setProfile({ name: 'Ann Lee', avatar: '' });
    await waitFor('removed', () => peerOf(b).avatar === undefined && b.chat(chatId).avatar === undefined);
    expect(await a.engine.getProfile()).toEqual({ name: 'Ann Lee' });

    // blind server: the picture never appears in the clear
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}'`))).toBeGreaterThanOrEqual(5);
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and position('SECRET-AVATAR'::bytea in envelope) > 0`))).toBe(0);
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and position('avatar'::bytea in envelope) > 0`))).toBe(0);
    for (const c of [a, b]) await c.engine.stop();
  });
});
