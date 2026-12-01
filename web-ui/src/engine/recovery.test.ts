// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { generateIdentity } from '../crypto/identity';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { RecoveryServer } from './recovery-server.test-util';
import { b64, newUuid } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

function world() {
  const be = new FakeBackend();
  const srv = new RecoveryServer(be);
  const mk = (store = new MemoryStore()): Promise<Engine> =>
    Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: srv.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
  return { be, srv, mk };
}

describe('recovery code: management on the existing device', () => {
  it('status, create, replace (the old code stops working), delete', async () => {
    const { srv, mk } = world();
    const a = await mk();
    await a.onboard({ setupToken: 't' });
    expect(await a.recoveryStatus()).toEqual({ exists: false });
    const first = (await a.createRecovery()).code;
    expect(first).toMatch(/^([0-9A-Z]{4} ){7}[0-9A-Z]{4}$/);
    const st = await a.recoveryStatus();
    expect(st.exists).toBe(true);
    const second = (await a.createRecovery()).code;
    expect(second).not.toBe(first);
    expect(srv.hasRow).toBe(true);
    // the replaced code is dead
    const b = await mk();
    await expect(b.restoreWithCode(first)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    await a.deleteRecovery();
    expect(await a.recoveryStatus()).toEqual({ exists: false });
    await expect(b.restoreWithCode(second)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
  });

  it('with an app lock the secret is required and verified through the throttle first; nothing is created without it', async () => {
    const { srv, mk } = world();
    const a = await mk();
    await a.onboard({ setupToken: 't' });
    await a.enableAppLock('482913', { kind: 'pin' });
    await expect(a.createRecovery()).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(a.createRecovery('135790')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect(srv.calls.filter((c) => c.startsWith('PUT'))).toEqual([]); // nothing reached the server
    expect((await a.createRecovery('482913')).code).toHaveLength(39);
    expect(srv.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
    const ls = await a.lockStatus();
    expect(ls.failures).toBe(0); // the right secret reset the counter
  });

  it('maps server answers: offline -> OFFLINE, 429 -> RECOVERY_THROTTLED', async () => {
    const { be, srv, mk } = world();
    const a = await mk();
    await a.onboard({ setupToken: 't' });
    srv.force.set('/api/me/recovery', 429);
    await expect(a.createRecovery()).rejects.toMatchObject({ code: 'RECOVERY_THROTTLED' });
    be.down = true;
    await expect(a.recoveryStatus()).rejects.toMatchObject({ code: 'OFFLINE' });
  });
});

describe('restore on a new device', () => {
  async function original() {
    const w = world();
    const a = await w.mk();
    await a.onboard({ setupToken: 't' });
    const { code } = await a.createRecovery();
    await a.stop();
    return { ...w, a, code, userId: w.be.userId, oldDeviceId: w.be.deviceId };
  }

  it('the server accepts a fresh device: same account, new device id and key, role kept, an empty store', async () => {
    const w = await original();
    const store = new MemoryStore();
    const b = await w.mk(store);
    const r = await b.restoreWithCode(w.code);
    expect(r.userId).toBe(w.userId);
    expect(w.srv.completed).toBe(1);
    expect(w.be.deviceId).not.toBe(w.oldDeviceId);
    expect(b.sessionState).toBe('ready');
    expect(b.me.userId).toBe(w.userId);
    expect(b.me.deviceId).toBe(w.be.deviceId);
    expect(b.me.fingerprint).not.toBe(w.a.me.fingerprint); // new keys: the account CONTINUES, the key does not move
    expect(b.listChats()).toEqual([]);
    expect(await store.listChats()).toEqual([]);
    expect(await store.listOutbox()).toEqual([]);
    // persisted exactly like a registration (plus the one-shot "no history" flag)
    type Dev = Record<string, unknown> & { spks: { published: boolean; privateKey: CryptoKey }[]; identityPrivate: CryptoKey };
    const restored = (await store.getMeta<Dev>('device'))!;
    const regStore = new MemoryStore();
    const reg = await world().mk(regStore);
    await reg.onboard({ setupToken: 't' });
    const registered = (await regStore.getMeta<Dev>('device'))!;
    expect(Object.keys(restored).sort()).toEqual([...Object.keys(registered), 'restorePending'].sort());
    expect(restored).toMatchObject({ version: 1, registered: true, userId: w.userId, role: 'admin', restorePending: true });
    expect(restored.spks.map((k) => k.published)).toEqual([true]);
    expect(restored.identityPrivate.extractable).toBe(false);
    expect(restored.spks[0]!.privateKey.extractable).toBe(false);
    expect(restored.restoreSent).toBeUndefined();
    // the code is spent on the server
    expect(w.srv.hasRow).toBe(false);
    const c = await w.mk();
    await expect(c.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    // a restored session survives a restart like a registered one
    const again = await w.mk(store);
    expect(again.sessionState).toBe('ready');
    expect(again.me.deviceId).toBe(b.me.deviceId);
  });

  it('the typed code is checked offline: typos, aliases, separators; garbage never reaches the server', async () => {
    const w = await original();
    const b = await w.mk();
    const bad = w.code.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
    await expect(b.restoreWithCode(bad)).rejects.toMatchObject({ code: 'RECOVERY_CODE_INVALID', data: { reason: 'checksum' } });
    await expect(b.restoreWithCode('ABCD')).rejects.toMatchObject({ code: 'RECOVERY_CODE_INVALID', data: { reason: 'length', got: 4 } });
    await expect(b.restoreWithCode('')).rejects.toMatchObject({ code: 'RECOVERY_CODE_INVALID', data: { reason: 'empty' } });
    expect(w.srv.calls.filter((c) => c.includes('/recovery/start'))).toEqual([]);
    expect(b.sessionState).toBe('unregistered');
    // lower case, dashes and the Crockford aliases are fine
    const typed = w.code.toLowerCase().replace(/ /g, '-').replace(/0/g, 'o').replace(/1/g, 'l');
    await b.restoreWithCode(typed);
    expect(b.sessionState).toBe('ready');
  });

  it('a well-formed code the server does not know and a 429 give calm, distinct results; the device stays unregistered and can retry', async () => {
    const w = await original();
    const b = await w.mk();
    const unknown = (await (await import('../crypto/recovery')).encodeCode(crypto.getRandomValues(new Uint8Array(16)))).toString();
    await expect(b.restoreWithCode(unknown)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    w.srv.force.set('/api/recovery/start', 429);
    await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'RECOVERY_THROTTLED' });
    expect(b.sessionState).toBe('unregistered');
    await b.restoreWithCode(w.code); // same keys are reused, the retry works
    expect(b.sessionState).toBe('ready');
  });

  it('chats come back from chat_state: a chat first seen after a restore starts at the server last seq (no history); later chats start at joinedSeq', async () => {
    const w = await original();
    const b = await w.mk();
    await b.restoreWithCode(w.code);
    const peer = await generateIdentity();
    const peerId = newUuid();
    const chatId = newUuid();
    const later = newUuid();
    const state = (id: string, lastSeq: number, joinedSeq: number) => ({
      t: 'chat_state' as const,
      chatId: id,
      kind: 'direct' as const,
      lastSeq,
      joinedSeq,
      members: [
        { userId: w.userId, deviceId: w.be.deviceId, identityPub: b64(b.internals.ctx.session.identityPub), role: 'admin' as const, joinedSeq, deliveredSeq: 3, readSeq: 2, left: false },
        { userId: peerId, deviceId: newUuid(), identityPub: b64(peer.publicRaw), role: 'member' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false },
      ],
    });
    w.be.intercept = (s, f) => {
      if (f.t !== 'hello') return false;
      s.push({ t: 'welcome', serverTime: Date.now(), userId: w.userId, deviceId: w.be.deviceId });
      s.push(state(chatId, 40, 0));
      return true;
    };
    await b.start();
    await until('chat arrived', () => b.getChat(chatId));
    await until('hello burst done', () => !b.internals.ctx.session.restorePending);
    const rec = b.internals.ctx.chats.get(chatId)!;
    expect(rec.state).toBe('active');
    expect(rec.cursor).toBe(40); // history does not come back
    expect(rec.unread).toBe(0);
    expect(await b.internals.ctx.keys.loadSender(chatId)).toBeTruthy(); // a chat first learned from the server gets its sender chain (else the first message could not be distributed)
    expect(w.be.frames.some((f) => f.t === 'sync_more' && (f as { chatId: string }).chatId === chatId)).toBe(false);
    // the peer is not trusted from the server's word alone: the user decides (nothing alarming, the normal "waiting" state)
    expect(b.internals.ctx.contacts.get(peerId)?.trust).toBe('awaiting');
    // after the burst the flag is gone: a chat that appears later is created as for any new member
    w.be.inject(state(later, 7, 5));
    await until('later chat', () => b.getChat(later));
    expect(b.internals.ctx.chats.get(later)!.cursor).toBe(5);
    await b.stop();
  });

  it('a lost reply does not lose the account: the next attempt finds the device already registered and signs in', async () => {
    const w = await original();
    const store = new MemoryStore();
    const b = await w.mk(store);
    w.srv.loseCompleteReply = true;
    await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(b.sessionState).toBe('unregistered');
    expect(w.srv.completed).toBe(1);
    const b2 = await w.mk(store); // the page was reloaded
    await b2.restoreWithCode(w.code); // the code is spent (404 on start), but the device landed
    expect(b2.sessionState).toBe('ready');
    expect(b2.me.userId).toBe(w.userId);
    expect(b2.me.deviceId).toBe(w.be.deviceId);
  });

  describe('an unanswered restore: the probe never burns a landed restore', () => {
    type Dev = { restoreSent?: boolean };
    const flag = async (store: MemoryStore) => (await store.getMeta<Dev>('device'))!.restoreSent === true;
    const cases: [string, { status: number; error?: string }][] = [
      ['500', { status: 500 }],
      ['429', { status: 429, error: 'rate_limited' }],
      ['502', { status: 502 }],
    ];
    for (const via of ['code', 'link'] as const) {
      for (const [name, fail] of cases) {
        it(`${via}: it landed, the login probe answers ${name}: flag kept, retryable error, the next probe lands`, async () => {
          const w = await original();
          const token = b64(crypto.getRandomValues(new Uint8Array(32)));
          w.srv.tokens.set(token, 'live');
          const store = new MemoryStore();
          const b = await w.mk(store);
          const go = (e: Engine) => (via === 'code' ? e.restoreWithCode(w.code) : e.restoreWithLink(token));
          w.srv.loseCompleteReply = true;
          if (via === 'link') {
            w.srv.dropRequest = false;
            // the link endpoint has no reply-loss switch: land it first, then fake the lost answer by clearing the local state
          }
          if (via === 'code') {
            await expect(go(b)).rejects.toMatchObject({ code: 'OFFLINE' });
          } else {
            // land the link through a throwaway engine on the SAME keys: restoreSent stays set because the reply is lost
            const orig = w.srv.fetch;
            let lost = false;
            w.srv.fetch = async (u, i) => {
              const r = await orig(u, i);
              if (!lost && u.endsWith('/api/restore/complete')) {
                lost = true;
                throw new Error('network');
              }
              return r;
            };
            const b0 = await w.mk(store);
            await expect(go(b0)).rejects.toMatchObject({ code: 'OFFLINE' });
            w.srv.fetch = orig;
          }
          expect(w.srv.completed).toBe(1);
          expect(await flag(store)).toBe(true);
          w.srv.loginPlan.push(fail);
          const b2 = await w.mk(store);
          await expect(go(b2)).rejects.toMatchObject({ code: 'OFFLINE' });
          expect(await flag(store)).toBe(true); // NOT cleared by a transient error
          expect(b2.sessionState).toBe('unregistered');
          const b3 = await w.mk(store);
          await go(b3); // probe succeeds: the account is on this device
          expect(b3.sessionState).toBe('ready');
          expect(b3.me.userId).toBe(w.userId);
          expect(await flag(store)).toBe(false);
        });
      }
      it(`${via}: a definitive 401 from the probe means it never landed: the flag is cleared and the restore is sent again`, async () => {
        const w = await original();
        const token = b64(crypto.getRandomValues(new Uint8Array(32)));
        w.srv.tokens.set(token, 'live');
        const store = new MemoryStore();
        const b = await w.mk(store);
        const go = (e: Engine) => (via === 'code' ? e.restoreWithCode(w.code) : e.restoreWithLink(token));
        w.srv.dropRequest = true;
        await expect(go(b)).rejects.toMatchObject({ code: 'OFFLINE' });
        expect(w.srv.completed).toBe(0);
        expect(await flag(store)).toBe(true);
        const b2 = await w.mk(store);
        await go(b2); // login: device unknown (401 invalid_credentials) -> flag cleared -> normal restore
        expect(b2.sessionState).toBe('ready');
        expect(w.srv.completed).toBe(1);
        expect(await flag(store)).toBe(false);
      });
    }

    it('a 5xx on the final request itself keeps the flag (it may have landed); a 4xx clears it', async () => {
      const w = await original();
      const store = new MemoryStore();
      const orig = w.srv.fetch;
      let status = 502;
      w.srv.fetch = async (u, i) => (u.endsWith('/api/recovery/complete') ? { ok: false, status, text: async () => '' } : orig(u, i));
      const b = await w.mk(store);
      await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'OFFLINE' });
      expect(await flag(store)).toBe(true);
      const b2 = await w.mk(store); // probe says "unknown device": cleared, restore sent again (still 502 -> kept)
      await expect(b2.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'OFFLINE' });
      status = 400;
      const b3 = await w.mk(store);
      await expect(b3.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'RECOVERY_FAILED' });
      expect(await flag(store)).toBe(false);
    });
  });

  it('a refused link (this phone clock is behind the last link) is reported as bad_link, not a generic failure', async () => {
    const w = await original();
    const orig = w.srv.fetch;
    w.srv.fetch = async (u, i) => (u.endsWith('/api/recovery/complete') ? { ok: false, status: 400, text: async () => '{"error":"bad_link"}' } : orig(u, i));
    const b = await w.mk();
    await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'RECOVERY_FAILED', data: { code: 'bad_link', status: 400 } });
  });

  it('a server that answers for another account is refused (the device is not marked registered)', async () => {
    const w = await original();
    const store = new MemoryStore();
    const b = await w.mk(store);
    w.srv.answerForOtherUser = true;
    await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'AUTH' });
    expect(b.sessionState).toBe('unregistered');
    expect((await store.getMeta<{ registered: boolean }>('device'))!.registered).toBe(false);
  });

  it('restoreWithLink: the operator token works once; unknown or garbage tokens look the same', async () => {
    const w = await original();
    const token = b64(crypto.getRandomValues(new Uint8Array(32)));
    w.srv.tokens.set(token, 'live');
    const b = await w.mk();
    await expect(b.restoreWithLink('not a token')).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    await expect(b.restoreWithLink(b64(crypto.getRandomValues(new Uint8Array(32))))).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' });
    expect(w.srv.completed).toBe(0);
    await b.restoreWithLink(token);
    expect(b.sessionState).toBe('ready');
    expect(b.me.userId).toBe(w.userId);
    const c = await w.mk();
    await expect(c.restoreWithLink(token)).rejects.toMatchObject({ code: 'RECOVERY_NOT_FOUND' }); // used
  });

  it('an optional display name is stored as the profile; a registered engine refuses to restore', async () => {
    const w = await original();
    const b = await w.mk();
    await b.restoreWithCode(w.code, '  Ann ');
    expect((await b.getProfile())?.name).toBe('Ann');
    await expect(b.restoreWithCode(w.code)).rejects.toMatchObject({ code: 'ALREADY_REGISTERED' });
    await expect(b.restoreWithLink(b64(new Uint8Array(32)))).rejects.toMatchObject({ code: 'ALREADY_REGISTERED' });
  });
});
