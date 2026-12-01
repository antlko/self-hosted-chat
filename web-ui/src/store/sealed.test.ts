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
