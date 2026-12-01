// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MemoryStore } from './memory';
import { SealedStore } from './sealed';
import { storeConformance } from './conformance.test-util';
import { put } from './types';

/** Reversible stand-in cipher (the real one lives in the session layer). */
const cipher = { seal: async (_t: string, _pk: string, p: Uint8Array) => p.map((b) => b ^ 0x5a), open: async (_t: string, _pk: string, b: Uint8Array) => b.map((x) => x ^ 0x5a) };

storeConformance('sealed over memory', { open: async () => new SealedStore(new MemoryStore(), cipher) });

describe('SealedStore.listAllMembers', () => {
  it('returns exactly what the per-chat reads return, without touching the sealed tables', async () => {
    const inner = new MemoryStore();
    const s = new SealedStore(inner, cipher);
    const mem = (chatId: string, userId: string) => ({ chatId, userId, deviceId: 'd' + userId, identityPub: new Uint8Array([1, 2]), role: 'member' as const, joinedSeq: 3, deliveredSeq: 0, readSeq: 0, left: userId === 'u2', invitedBy: 'x' });
    await s.apply([put('members', mem('a', 'u1')), put('members', mem('b', 'u2')), put('members', mem('a', 'u2'))]);
    const all = await s.listAllMembers();
    for (const c of ['a', 'b']) expect(all.get(c)).toEqual(await s.listMembers(c));
    expect(all.get('a')!.map((m) => m.userId)).toEqual(['u1', 'u2']);
  });
});

describe('SealedStore: reactions at rest', () => {
  const row = { chatId: 'c', seq: 1, clientMsgId: 'cm', senderDevice: 'd', senderUserId: 'u', ts: 1, outgoing: false, state: 'ok' as const, kind: 'text' as const, body: { v: 1 as const, t: 'text' as const, text: 'hello' } };
  it('who reacted with what is sealed with the body, not stored in the clear', async () => {
    const inner = new MemoryStore();
    const s = new SealedStore(inner, cipher);
    await s.apply([put('messages', { ...row, reactions: [{ u: 'secret-user', e: '\u{1F525}', at: 1, s: 2 }] }), put('messages', { ...row, seq: 2, clientMsgId: 'cm2' })]);
    const raw = (await inner.getMessage('c', 1)) as unknown as Record<string, unknown>;
    expect(raw.reactions).toBeUndefined();
    expect(JSON.stringify(raw)).not.toContain('secret-user');
    expect((await s.getMessage('c', 1))!.reactions).toEqual([{ u: 'secret-user', e: '\u{1F525}', at: 1, s: 2 }]);
    // rows written before reactions existed (payload = the bare body) still open
    expect((await s.getMessage('c', 2))).toMatchObject({ body: row.body });
    expect((await s.getMessage('c', 2))!.reactions).toBeUndefined();
  });
  it('reaction intents (meta rxintents:*) are sealed; other meta stays readable; an old plaintext value still reads', async () => {
    const inner = new MemoryStore();
    const s = new SealedStore(inner, cipher);
    const val = [{ id: 'x', userId: 'secret-user', e: '\u{1F525}' }];
    await s.apply([put('meta', { key: 'rxintents:c', value: val }), put('meta', { key: 'idxrm:c', value: [1] })]);
    expect(JSON.stringify(await inner.getMeta('rxintents:c'))).not.toContain('secret-user');
    expect(await inner.getMeta('idxrm:c')).toEqual([1]);
    expect(await s.getMeta('rxintents:c')).toEqual(val);
    await inner.apply([put('meta', { key: 'rxintents:old', value: val })]);
    expect(await s.getMeta('rxintents:old')).toEqual(val);
  });
});
