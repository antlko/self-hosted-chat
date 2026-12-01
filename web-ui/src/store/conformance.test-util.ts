import { describe, expect, it } from 'vitest';
import { type LocalStore, type MessageRecord, del, put } from './types';

export interface StoreFactory {
  /** Fresh empty store. */
  open(): Promise<LocalStore>;
  /** Optional: reopen the same persistent data after close() (durability check). */
  reopen?(prev: LocalStore): Promise<LocalStore>;
}

const msg = (chatId: string, seq: number, over: Partial<MessageRecord> = {}): MessageRecord => ({
  chatId,
  seq,
  clientMsgId: `cm-${chatId}-${seq}`,
  senderDevice: 'dev',
  senderUserId: 'usr',
  ts: 1000 + seq,
  outgoing: false,
  state: 'ok',
  kind: 'text',
  body: { v: 1, t: 'text', text: `m${seq}` },
  ...over,
});

const chat = (chatId: string) => ({ chatId, kind: 'direct' as const, state: 'active' as const, role: 'admin' as const, createdAt: 1, joinedSeq: 0, serverLastSeq: 0, cursor: 0, readSeq: 0, lastActivityTs: 1, unread: 0 });

/** The same behavioural suite is run against every LocalStore implementation. */
export function storeConformance(name: string, f: StoreFactory): void {
  describe(`LocalStore conformance: ${name}`, () => {
    it('meta/settings round trip and isolate copies', async () => {
      const s = await f.open();
      await s.apply([put('meta', { key: 'a', value: { x: [1, 2] } }), put('settings', { key: 's', value: 'v' })]);
      const a = await s.getMeta<{ x: number[] }>('a');
      a!.x.push(3);
      expect((await s.getMeta<{ x: number[] }>('a'))!.x).toEqual([1, 2]);
      expect(await s.getSetting('s')).toBe('v');
      expect(await s.getMeta('missing')).toBeUndefined();
    });

    it('stores non-extractable CryptoKeys and bytes in meta', async () => {
      const s = await f.open();
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
      await s.apply([put('meta', { key: 'device', value: { priv: kp.privateKey, raw: new Uint8Array([1, 2, 3]) } })]);
      const d = (await s.getMeta<{ priv: CryptoKey; raw: Uint8Array }>('device'))!;
      expect(d.raw).toEqual(new Uint8Array([1, 2, 3]));
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, d.priv, new Uint8Array([9]));
      expect(sig.byteLength).toBe(64);
    });

    it('messages: ordered queries, ranges, limits, client-id lookup, has', async () => {
      const s = await f.open();
      await s.apply([5, 1, 3, 2, 4, 6, 7, 8].map((n) => put('messages', msg('c1', n))));
      await s.apply([put('messages', msg('c2', 1))]);
      expect((await s.queryMessages('c1', { limit: 3, order: 'desc' })).map((m) => m.seq)).toEqual([8, 7, 6]);
      expect((await s.queryMessages('c1', { limit: 3, order: 'asc', afterSeq: 4 })).map((m) => m.seq)).toEqual([5, 6, 7]);
      expect((await s.queryMessages('c1', { limit: 10, order: 'desc', beforeSeq: 4 })).map((m) => m.seq)).toEqual([3, 2, 1]);
      expect((await s.queryMessages('c1', { limit: 10, order: 'asc', afterSeq: 2, beforeSeq: 5 })).map((m) => m.seq)).toEqual([3, 4]);
      expect(await s.queryMessages('c1', { limit: 0, order: 'asc' })).toEqual([]);
      expect(await s.queryMessages('nope', { limit: 5, order: 'asc' })).toEqual([]);
      expect(await s.hasMessage('c1', 3)).toBe(true);
      expect(await s.hasMessage('c1', 9)).toBe(false);
      expect(await s.hasMessage('c2', 2)).toBe(false);
      expect([...(await s.existingSeqs('c1', [1, 3, 9, 8, 100]))].sort((a, b) => a - b)).toEqual([1, 3, 8]);
      expect((await s.existingSeqs('c1', [])).size).toBe(0);
      expect((await s.findMessageByClientId('c1', 'cm-c1-4'))!.seq).toBe(4);
      expect(await s.findMessageByClientId('c2', 'cm-c1-4')).toBeUndefined();
      // overwrite keeps one row
      await s.apply([put('messages', msg('c1', 4, { state: 'failed', reason: 'x' }))]);
      expect((await s.queryMessages('c1', { limit: 100, order: 'asc' })).length).toBe(8);
      expect((await s.getMessage('c1', 4))!.reason).toBe('x');
      await s.apply([del('messages', 'c1', 4)]);
      expect(await s.getMessage('c1', 4)).toBeUndefined();
      expect(await s.hasMessage('c1', 4)).toBe(false);
    });

    it('messages: reactions round-trip through every read path and an overwrite without them clears them', async () => {
      const s = await f.open();
      const reactions = [
        { u: 'u1', e: '\u2764\uFE0F', at: 5, s: 7 },
        { u: 'u2', e: '', at: 6, s: 8 },
      ];
      await s.apply([put('messages', msg('c1', 1, { reactions })), put('messages', msg('c1', 2))]);
      expect((await s.getMessage('c1', 1))!.reactions).toEqual(reactions);
      expect((await s.queryMessages('c1', { limit: 5, order: 'asc' }))[0]!.reactions).toEqual(reactions);
      expect((await s.findMessageByClientId('c1', 'cm-c1-1'))!.reactions).toEqual(reactions);
      expect((await s.getMessage('c1', 1))!.body).toEqual({ v: 1, t: 'text', text: 'm1' });
      expect((await s.getMessage('c1', 2))!.reactions).toBeUndefined();
      await s.apply([put('messages', msg('c1', 1))]);
      expect((await s.getMessage('c1', 1))!.reactions).toBeUndefined();
    });

    it('apply is atomic: an invalid op leaves nothing applied', async () => {
      const s = await f.open();
      await expect(s.apply([put('chats', chat('a')), { op: 'del', table: 'members', key: ['only-one-part'] }])).rejects.toBeDefined();
      expect(await s.listChats()).toEqual([]);
    });

    it('members, pending, outbox order, secrets prefix, drafts, contacts', async () => {
      const s = await f.open();
      const mem = (chatId: string, userId: string) => ({ chatId, userId, deviceId: 'd', identityPub: new Uint8Array([1]), role: 'member' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false });
      await s.apply([
        put('members', mem('a', 'u1')),
        put('members', mem('a', 'u2')),
        put('members', mem('ab', 'u3')),
        put('pending', { chatId: 'a', seq: 10, senderDevice: 'd' }),
        put('pending', { chatId: 'a', seq: 2, senderDevice: 'd' }),
        put('pending', { chatId: 'b', seq: 1, senderDevice: 'd' }),
        put('outbox', { clientMsgId: 'z', chatId: 'a', ordinal: 2, envelope: new Uint8Array([1]), body: { v: 1, t: 'text', text: 'z' }, createdAt: 1, state: 'pending', attempts: 0 }),
        put('outbox', { clientMsgId: 'y', chatId: 'a', ordinal: 1, envelope: new Uint8Array([2]), body: { v: 1, t: 'text', text: 'y' }, createdAt: 1, state: 'pending', attempts: 0 }),
        put('secrets', { key: 'recv:a:1', blob: new Uint8Array([1]) }),
        put('secrets', { key: 'recv:a:2', blob: new Uint8Array([2]) }),
        put('secrets', { key: 'sender:a', blob: new Uint8Array([3]) }),
        put('drafts', { chatId: 'a', text: 'hi', updatedAt: 1 }),
        put('contacts', { userId: 'u1', deviceId: 'd', identityPub: new Uint8Array([1]), trust: 'verified', firstSeenAt: 1 }),
      ]);
      expect((await s.listMembers('a')).map((m) => m.userId).sort()).toEqual(['u1', 'u2']);
      const all = await s.listAllMembers();
      expect([...all.keys()].sort()).toEqual(['a', 'ab']);
      expect(all.get('a')).toEqual(await s.listMembers('a'));
      expect(all.get('ab')).toEqual(await s.listMembers('ab'));
      expect((await s.listAllMembers()).get('a')![0]!.identityPub).toEqual(new Uint8Array([1]));
      all.get('a')!.length = 0; // copies: mutating the result never changes the store
      expect((await s.listMembers('a')).length).toBe(2);
      expect((await s.listPending('a')).map((p) => p.seq)).toEqual([2, 10]);
      expect((await s.listOutbox()).map((o) => o.clientMsgId)).toEqual(['y', 'z']);
      expect(await s.listSecretKeys('recv:a:')).toEqual(['recv:a:1', 'recv:a:2']);
      expect(await s.listSecretKeys('x')).toEqual([]);
      expect((await s.getSecret('sender:a'))!.blob).toEqual(new Uint8Array([3]));
      expect((await s.getDraft('a'))!.text).toBe('hi');
      expect((await s.listDrafts()).length).toBe(1);
      expect((await s.listContacts())[0]!.trust).toBe('verified');
      await s.apply([del('outbox', 'y'), del('drafts', 'a'), del('pending', 'a', 2), del('secrets', 'recv:a:1'), del('members', 'a', 'u1')]);
      expect((await s.listOutbox()).map((o) => o.clientMsgId)).toEqual(['z']);
      expect(await s.getDraft('a')).toBeUndefined();
      expect((await s.listPending('a')).map((p) => p.seq)).toEqual([10]);
      expect(await s.listSecretKeys('recv:')).toEqual(['recv:a:2']);
      expect((await s.listMembers('a')).length).toBe(1);
    });

    it('clear() wipes all tables', async () => {
      const s = await f.open();
      await s.apply([put('chats', chat('a')), put('messages', msg('a', 1)), put('meta', { key: 'k', value: 1 })]);
      await s.clear();
      expect(await s.listChats()).toEqual([]);
      expect(await s.hasMessage('a', 1)).toBe(false);
      expect(await s.getMeta('k')).toBeUndefined();
    });

    if (f.reopen) {
      it('data survives close and reopen', async () => {
        const s = await f.open();
        await s.apply([put('chats', chat('a')), put('messages', msg('a', 1)), put('secrets', { key: 'k', blob: new Uint8Array([7]) })]);
        await s.close();
        const r = await f.reopen!(s);
        expect((await r.listChats())[0]!.chatId).toBe('a');
        expect((await r.getMessage('a', 1))!.body).toEqual({ v: 1, t: 'text', text: 'm1' });
        expect((await r.getSecret('k'))!.blob).toEqual(new Uint8Array([7]));
      });
    }
  });
}
