// @vitest-environment node
/** QR move state machines (docs/PROTOCOL.md section 16): the OLD and the NEW device against a stand-in for the server's rendezvous. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { decodeQr, generateEphemeral } from '../crypto/move';
import { MemoryStore } from '../store/memory';
import { MemoryLocks } from './locks';
import { deriveMoveKeys, sealAnswer } from '../crypto/move';
import { createSignedPrekey, generateIdentity } from '../crypto';
import { put } from '../store/types';
import { newUuid, uuidToBytes } from './util';
import { EngineError } from './errors';
import { concat } from '../crypto/bytes';
import type { LocalStore } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { MoveServer } from './move-server.test-util';
import { addPeer } from './peer.test-util';
import { b64, unb64 } from './util';

vi.setConfig({ testTimeout: 30_000 });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any; // records read straight from the store
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 6000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

function world() {
  const be = new FakeBackend();
  const srv = new MoveServer(be);
  const clock = { offset: 0 };
  const mk = (store: LocalStore = new MemoryStore(), locks?: MemoryLocks): Promise<Engine> =>
    Engine.create({
      store,
      baseUrl: 'http://fake',
      origin: 'http://fake',
      fetch: srv.fetch,
      webSocket: be.webSocket,
      env: new ManualEnv(),
      storage: null,
      allowUnlockedSingleTab: true,
      ackDebounceMs: 5,
      lockIterations: 1000,
      minIterations: 1000,
      now: () => Date.now() + clock.offset,
      testHooks: { movePollMs: 15 },
      ...(locks ? { locks } : {}),
    });
  /** The old phone: an account with a profile, a group with a verified peer (and the peer's chain), started and caught up. */
  const mkOld = async () => {
    const store = new MemoryStore();
    const e = await mk(store);
    await e.onboard({ setupToken: 't' });
    await e.setProfile({ name: 'Ann' });
    const chatId = await e.createChat('group', 'Team');
    const peer = await addPeer(e, chatId, { trust: 'verified' });
    await peer.installChain();
    be.bundles.set(peer.deviceId, peer.bundle);
    await e.start();
    await until('online', () => e.connectionState === 'connected');
    await sleep(40);
    return { e, store, chatId, peer, deviceId: e.me.deviceId };
  };
  /** Both phones up to the codes on screen. */
  const pair = async () => {
    const a = await mkOld();
    const a2 = await mk();
    const inn = await a2.moveIn();
    const out = await a.e.moveOut();
    await out.start();
    await out.offer(inn.state.qr!);
    await until('new phone shows the codes', () => inn.state.phase === 'compare');
    return { a, a2, inn, out };
  };
  const calls = (re: RegExp): string[] => srv.calls.filter((c) => re.test(c));
  return { be, srv, mk, mkOld, pair, calls, clock };
}

describe('OLD device: preconditions block, each by itself, and nothing is sent', () => {
  it('offline, not caught up, messages waiting, lock secret missing or wrong', async () => {
    const w = world();
    const a = await w.mkOld();
    const ctx = a.e.internals.ctx;
    const out = await a.e.moveOut();
    expect(out.readiness()).toEqual({ online: true, caughtUp: true, outboxEmpty: true, lock: false });

    // messages waiting to be sent
    w.be.holdAcks = true;
    await a.e.sendText(a.chatId, 'not acknowledged yet');
    expect(out.readiness().outboxEmpty).toBe(false);
    await expect(out.start()).rejects.toMatchObject({ code: 'MOVE_FAILED', data: { reason: 'not-ready', missing: 'outbox' } });
    w.be.releaseAcks();
    await until('acked', () => ctx.outbox.size === 0);

    // a chat that is behind the server
    const chat = ctx.chats.get(a.chatId)!;
    ctx.chats.set(a.chatId, { ...chat, serverLastSeq: chat.cursor + 3 });
    await expect(out.start()).rejects.toMatchObject({ data: { reason: 'not-ready', missing: 'syncing' } });
    ctx.chats.set(a.chatId, chat);

    // offline
    w.be.down = true;
    w.be.dropAll();
    await until('offline', () => a.e.connectionState !== 'connected');
    await expect(out.start()).rejects.toMatchObject({ data: { reason: 'not-ready', missing: 'offline' } });
    w.be.down = false;
    a.e.retryConnection();
    await until('back online', () => a.e.connectionState === 'connected');
    await sleep(40);

    // the app lock: the secret is required, checked through the throttle, a wrong one counts
    await a.e.enableAppLock('482913', { kind: 'pin' });
    expect(out.readiness().lock).toBe(true);
    await expect(out.start()).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(out.start('135790')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect((await a.e.lockStatus()).failures).toBe(1);
    await out.start('482913'); // the right one passes
    expect(w.calls(/./)).toEqual([]); // not one request reached the rendezvous
    await a.e.stop();
  });

  it('offer needs start(); a scanned code that is not a move code changes nothing', async () => {
    const w = world();
    const a = await w.mkOld();
    const out = await a.e.moveOut();
    await expect(out.offer('https://fake/m#AAAA')).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await out.start();
    for (const junk of ['hello', 'https://fake/j#abc', 'https://other.example/m#' + 'A'.repeat(110), 'https://fake/m#' + 'A'.repeat(110)]) {
      await expect(out.offer(junk)).rejects.toMatchObject({ code: 'MOVE_FAILED', data: { reason: 'bad-qr' } });
      expect(out.state.phase).toBe('idle'); // the person scans the right one
    }
    expect(w.calls(/./)).toEqual([]);
    await a.e.stop();
  });

  it('a QR of ANOTHER server is refused even when it is well formed', async () => {
    const w = world();
    const a = await w.mkOld();
    const a2 = await w.mk();
    const inn = await a2.moveIn();
    const other = inn.state.qr!.replace('http://fake/m#', 'http://elsewhere.example/m#');
    const out = await a.e.moveOut();
    await out.start();
    await expect(out.offer(other)).rejects.toMatchObject({ data: { reason: 'bad-qr' } });
    expect(w.calls(/POST move\/\{rid\}\/offer/)).toEqual([]);
    inn.dispose();
    await a.e.stop();
  });
});

describe('the codes', () => {
  it('both phones compute the same six digits, and nothing is answered or committed before the taps', async () => {
    const w = world();
    const { a, inn, out } = await w.pair();
    expect(out.state.phase).toBe('compare');
    expect(out.state.sas).toMatch(/^\d{6}$/);
    expect(inn.state.sas).toBe(out.state.sas);
    await sleep(120);
    expect(w.calls(/answer|commit/)).toEqual([]); // no answer is published and nothing is committed on a display alone
    // the old phone taps first: it waits, still no commit (no answer yet)
    await out.confirm();
    expect(out.state.phase).toBe('waiting');
    await sleep(120);
    expect(w.calls(/answer|commit/)).toEqual([]);
    // only now the new phone taps: the answer goes out, then the commit follows
    await inn.confirm();
    await until('moved', () => out.state.phase === 'moved');
    expect(w.calls(/answer/)).toHaveLength(1);
    expect(w.calls(/commit/)).toHaveLength(1);
    expect(w.calls(/answer|commit/).map((c) => c.replace(/ .*\[/, ' ['))).toEqual(['POST [new]', 'POST [old]'].map((x) => x));
    void a;
  });

  it('the NEW phone taps first: its answer is there, yet the old phone commits nothing until its own tap', async () => {
    const w = world();
    const { a, inn, out } = await w.pair();
    await inn.confirm();
    await until('answer published', () => w.calls(/answer/).length === 1);
    await sleep(200); // several polls of the old phone
    expect(w.calls(/commit/)).toEqual([]);
    expect(out.state.phase).toBe('compare');
    await out.confirm();
    await until('moved', () => out.state.phase === 'moved');
    expect(w.calls(/commit/)).toHaveLength(1);
    void a;
  });

  it('"The codes differ" on the OLD phone: the rendezvous is deleted, nothing is committed, the phone keeps running; the new phone wipes itself', async () => {
    const w = world();
    const { a, a2, inn, out } = await w.pair();
    await out.reject();
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'cancelled' });
    expect(w.calls(/DELETE/)).toEqual(['DELETE move/{rid} [old]']);
    expect(w.calls(/commit|answer/)).toEqual([]);
    expect(w.srv.rows.size).toBe(0);
    expect(a.e.connectionState).toBe('connected');
    expect(a.e.sessionState).toBe('ready');
    await until('the new phone noticed', () => inn.state.phase === 'failed');
    expect(inn.state.reason).toBe('expired');
    expect(a2.sessionState).toBe('unregistered');
    expect(await a2.movePending()).toBe(false);
    expect(await (a2.internals.ctx.o.store as MemoryStore).getMeta('device')).toBeUndefined();
    await a.e.stop();
  });

  it('"The codes differ" on the NEW phone: no answer is ever published, the rid is deleted, the new keys are wiped', async () => {
    const w = world();
    const { a, a2, inn, out } = await w.pair();
    expect(await inn.cancel()).toBe('wiped');
    expect(inn.state).toMatchObject({ phase: 'failed', reason: 'cancelled' });
    expect(w.calls(/answer/)).toEqual([]);
    expect(w.calls(/DELETE/)).toEqual(['DELETE move/{rid} [new]']);
    expect(w.srv.rows.size).toBe(0);
    expect(a2.sessionState).toBe('unregistered');
    expect(await a2.movePending()).toBe(false);
    expect(await a2.internals.ctx.o.store.getMeta('device')).toBeUndefined();
    expect(await a2.internals.ctx.o.store.getMeta('move')).toBeUndefined();
    await until('the old phone sees it ended', () => out.state.phase === 'failed' || w.srv.rows.size === 0);
    await out.reject();
    expect(w.calls(/commit/)).toEqual([]);
    await a.e.stop();
  });
});

describe('the offer-first attacker', () => {
  it('the real old phone gets "another request is open" and commits nothing; the new phone, told to stop, answers nothing and deletes the rid', async () => {
    const w = world();
    const a = await w.mkOld();
    const a2 = await w.mk();
    const inn = await a2.moveIn();
    const qrText = inn.state.qr!;
    const qr = (await decodeQr(qrText))!;
    const attacker = await generateEphemeral();
    w.srv.offerAs(b64(qr.rid), attacker.publicRaw); // someone who saw the QR offers first
    await until('the new phone shows codes (of the attacker session)', () => inn.state.phase === 'compare');
    const out = await a.e.moveOut();
    await out.start();
    await expect(out.offer(qrText)).rejects.toMatchObject({ code: 'MOVE_FAILED', data: { reason: 'busy' } });
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'busy' });
    expect(w.calls(/DELETE/)).toEqual([]); // the old phone never deletes a rendezvous that is not its own
    // the person sees no matching code on the old phone and presses "differ" on the new one
    expect(await inn.cancel()).toBe('wiped');
    expect(w.calls(/answer|commit/)).toEqual([]);
    expect(w.srv.rows.size).toBe(0);
    expect(a2.sessionState).toBe('unregistered');
    await a.e.stop();
  });

  it('a commit nobody here agreed to (a hostile server saying "committed") is never followed: no login, no package read', async () => {
    const w = world();
    const a2 = await w.mk();
    const inn = await a2.moveIn();
    const qr = (await decodeQr(inn.state.qr!))!;
    const attacker = await generateEphemeral();
    w.srv.offerAs(b64(qr.rid), attacker.publicRaw);
    await until('compare', () => inn.state.phase === 'compare');
    const row = w.srv.rows.get(b64(qr.rid))!;
    row.state = 'committed';
    row.pkg = b64(new Uint8Array(50));
    await until('refused', () => inn.state.phase === 'failed');
    expect(inn.state.reason).toBe('refused');
    expect(w.be.logins).toBe(0);
    expect(w.calls(/package/)).toEqual([]);
    expect(a2.sessionState).toBe('unregistered');
    expect(await a2.internals.ctx.o.store.getMeta('device')).toBeUndefined();
  });
});

describe('the whole move', () => {
  it('commits once; the new phone logs in, reads the package once, imports it only after "continue"; chats, trust and chains arrive, own sender chains do not', async () => {
    const w = world();
    const { a, a2, inn, out } = await w.pair();
    const oldSenderSkId = a.e.internals.ctx.keys.senders.get(a.chatId)!.chain.skId;
    expect(w.be.logins).toBe(0);
    await out.confirm({ lang: 'ru', theme: 'dark', 'calls.loud': '1', junk: '<x>' });
    await inn.confirm();
    await until('the old phone is done', () => out.state.phase === 'moved');
    await until('the new phone waits for "continue"', () => inn.state.phase === 'confirm');
    // server side
    expect(w.srv.links).toHaveLength(1);
    expect(w.srv.retired.has(a.deviceId)).toBe(true);
    expect(w.be.deviceId).toBe(a2.me.deviceId);
    // the old phone stopped (the cut point) and is not running
    expect(a.e.connectionState).not.toBe('connected');
    // the new phone is logged in but has imported NOTHING yet
    expect(w.be.logins).toBeGreaterThanOrEqual(1);
    expect(a2.listChats()).toEqual([]);
    expect(inn.state).toMatchObject({ phase: 'confirm', name: 'Ann' });
    expect(inn.state.fingerprint).toBe(a2.me.fingerprint);
    const order = w.calls(/./).map((c) => c.replace(/\{rid\}\/?/, ''));
    expect(order.indexOf('GET move/package [new]')).toBeGreaterThan(-1);
    // the package was read once: the row is gone
    expect(w.srv.rows.size).toBe(0);

    await inn.accept();
    expect(inn.state.phase).toBe('done');
    expect(inn.state.imported).toBe(true);
    expect(inn.state.prefs).toEqual({ lang: 'ru', theme: 'dark', 'calls.loud': '1' }); // 'junk' never travels
    expect(await a2.getProfile()).toEqual({ name: 'Ann' });
    const chat = a2.getChat(a.chatId)!;
    expect(chat).toMatchObject({ title: 'Team', state: 'active', unread: 0 });
    expect(chat.members.find((m) => m.userId === a.peer.userId)).toMatchObject({ trust: 'verified' });
    expect(a2.listChats().map((c) => c.chatId)).toEqual([a.chatId]);

    // the peer's receiver chain moved: a message of that chain still opens here
    const sealed = await a.peer.seal('in flight', 1);
    expect(await a2.internals.ctx.keys.tryOpenWithHeldKeys(a.chatId, a.peer.deviceId, unb64(sealed.envelope), a.peer.identity.publicRaw, sealed.clientMsgId)).toBe('opened');
    // the OWN sender chain did not move: this device has a fresh one
    const mine = a2.internals.ctx.keys.senders.get(a.chatId);
    expect(mine).toBeDefined();
    expect(mine!.chain.skId).not.toBe(oldSenderSkId);

    // the new phone starts, announces its sender key to the peer and its profile again
    const dmsBefore = w.be.frames.filter((f) => f.t === 'send_dm').length;
    await a2.start();
    await until('connected', () => a2.connectionState === 'connected');
    await until('sender key distributed to the peer', () => w.be.frames.filter((f) => f.t === 'send_dm').length > dmsBefore);
    await until('profile queued again', () => w.be.frames.some((f) => f.t === 'send') || a2.internals.ctx.outbox.size > 0);
    await a2.stop();
  });

  it('the old identity key signed a move link that names exactly the new phone (the server checked it; so does the new phone)', async () => {
    const w = world();
    const { a, a2, inn, out } = await w.pair();
    await out.confirm();
    await inn.confirm();
    await until('moved', () => out.state.phase === 'moved');
    await until('the new phone is the account', () => inn.state.phase === 'confirm');
    const { parseLink } = await import('../crypto/continuity');
    const l = parseLink(w.srv.links[0]!.link)!;
    expect(l.kind).toBe('move');
    expect(b64(l.ikNew)).toBe(b64(a2.internals.ctx.session.identityPub));
    expect(a.e.me.userId).toBe(a2.me.userId);
    inn.dispose();
  });

  it('a crash after the commit: the next start of the old phone gets device_retired and reports the account as "moved"', async () => {
    const w = world();
    const { a, inn, out } = await w.pair();
    await out.confirm();
    await inn.confirm();
    await until('moved', () => out.state.phase === 'moved');
    const reborn = await w.mk(a.store); // same storage, the page was reloaded before the erase finished
    const seen: (string | null)[] = [];
    reborn.events.on('accountGone', (p) => seen.push(p.reason));
    w.be.meStatus = 401;
    await reborn.start();
    await until('moved screen', () => reborn.accountGone === 'moved');
    expect(seen).toContain('moved');
    await reborn.stop();
    inn.dispose();
  });
});

describe('OLD device: every failure of the commit', () => {
  const run = async (arrange: (w: ReturnType<typeof world>) => void) => {
    const w = world();
    const p = await w.pair();
    arrange(w);
    await p.out.confirm();
    await p.inn.confirm();
    await until('the old phone ended', () => p.out.state.phase === 'failed' || p.out.state.phase === 'moved');
    return { w, ...p };
  };

  it('a refusal by the server keeps the phone intact and running', async () => {
    const { w, a, out, inn } = await run((x) => x.srv.force.set('POST /commit', { status: 500, error: 'internal' }));
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'failed' });
    await until('the engine runs again', () => a.e.connectionState === 'connected');
    expect(a.e.sessionState).toBe('ready');
    expect(w.srv.retired.size).toBe(0);
    expect(w.srv.links).toHaveLength(0);
    inn.dispose();
    await a.e.stop();
  });

  it('too large: said plainly, intact', async () => {
    const { out, a, inn } = await run((x) => x.srv.force.set('POST /commit', { status: 413, error: 'too_large' }));
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'too-large' });
    await until('running', () => a.e.connectionState === 'connected');
    inn.dispose();
    await a.e.stop();
  });

  it('no answer from the server and the commit did NOT land: intact and running again', async () => {
    const { out, a, w, inn } = await run((x) => x.srv.force.set('POST /commit', 'network'));
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'offline' });
    await until('running', () => a.e.connectionState === 'connected');
    expect(w.srv.retired.size).toBe(0);
    inn.dispose();
    await a.e.stop();
  });

  it('no answer from the server but the commit DID land: the phone does NOT erase itself on a login answer alone; it reports "moved" and the app shows the erase button', async () => {
    const { out, w, inn, a } = await run((x) => (x.srv.loseCommitReply = true));
    expect(out.state).toMatchObject({ phase: 'failed', reason: 'moved' }); // never the automatic "moved" of a received reply
    expect(a.e.accountGone).toBe('moved');
    expect(w.srv.retired.size).toBe(1);
    inn.dispose();
  });

  it('messages queued after the codes appeared (outbox no longer empty at the cut point): nothing is committed and the phone runs on', async () => {
    const w = world();
    const { a, inn, out } = await w.pair();
    w.be.holdAcks = true;
    await a.e.sendText(a.chatId, 'typed while comparing');
    await out.confirm();
    await inn.confirm();
    await until('failed', () => out.state.phase === 'failed');
    expect(out.state.reason).toBe('not-ready');
    expect(w.calls(/commit/)).toEqual([]);
    expect(w.srv.links).toHaveLength(0);
    w.be.releaseAcks();
    await until('running', () => a.e.connectionState === 'connected');
    inn.dispose();
    await a.e.stop();
  });
});

describe('NEW device', () => {
  it('persists its keys and the rendezvous state BEFORE anything is sent; the ephemeral key is not extractable', async () => {
    const w = world();
    const store = new MemoryStore();
    const seen: { device?: Loose; move?: Loose } = {};
    w.srv.onCreate = async () => {
      seen.device = await store.getMeta('device');
      seen.move = await store.getMeta('move');
    };
    const e = await w.mk(store);
    const inn = await e.moveIn();
    expect(inn.state.phase).toBe('qr');
    expect(seen.device).toBeDefined();
    expect(seen.device.registered).toBe(false);
    expect(seen.device.identityPrivate.extractable).toBe(false);
    expect(seen.move).toBeDefined();
    expect(seen.move.ePriv.extractable).toBe(false);
    expect(seen.move.token.length).toBe(1 + 12 + 32 + 16); // the token is sealed, never plain
    expect(seen.move.rid.length).toBe(16);
    expect(inn.state.qr).toMatch(/^http:\/\/fake\/m#[A-Za-z0-9_-]{110}$/);
    inn.dispose();
  });

  it('a reload resumes the same request (same QR, no second request created)', async () => {
    const w = world();
    const store = new MemoryStore();
    const e1 = await w.mk(store);
    const a = await e1.moveIn();
    const qr = a.state.qr;
    a.dispose();
    const e2 = await w.mk(store);
    expect(await e2.movePending()).toBe(true);
    const b = await e2.moveIn();
    expect(b.state.phase).toBe('qr');
    expect(b.state.qr).toBe(qr);
    expect(w.calls(/^POST move \[/)).toHaveLength(1);
    expect(w.srv.rows.size).toBe(1);
    b.dispose();
  });

  it('a reload after the tap resumes and finishes; the tap is persisted before the answer leaves', async () => {
    const w = world();
    const a = await w.mkOld();
    const store = new MemoryStore();
    const e1 = await w.mk(store);
    const inn = await e1.moveIn();
    const out = await a.e.moveOut();
    await out.start();
    await out.offer(inn.state.qr!);
    await until('compare', () => inn.state.phase === 'compare');
    w.srv.force.set('POST /answer', 'network'); // the answer does not get out
    await out.confirm();
    await inn.confirm();
    const rec = await store.getMeta<{ confirmed: boolean }>('move');
    expect(rec!.confirmed).toBe(true); // durable although nothing was sent
    expect(w.calls(/answer/)).toHaveLength(1);
    inn.dispose();
    const e2 = await w.mk(store);
    const inn2 = await e2.moveIn();
    await until('the old phone commits', () => out.state.phase === 'moved');
    await until('the new phone finishes', () => inn2.state.phase === 'confirm');
    expect(inn2.state.name).toBe('Ann');
    inn2.dispose();
  });

  it('expiry: the request is deleted and the unfinished keys are wiped', async () => {
    const w = world();
    const store = new MemoryStore();
    const e = await w.mk(store);
    const inn = await e.moveIn();
    w.clock.offset = 11 * 60_000;
    await until('expired', () => inn.state.phase === 'failed');
    expect(inn.state.reason).toBe('expired');
    expect(w.calls(/DELETE/)).toHaveLength(1);
    expect(await store.getMeta('device')).toBeUndefined();
    expect(await store.getMeta('move')).toBeUndefined();
    expect(e.sessionState).toBe('unregistered');
  });

  it('cancel on the QR screen deletes the request and wipes; a rendezvous error on creation wipes too', async () => {
    const w = world();
    const store = new MemoryStore();
    const e = await w.mk(store);
    const inn = await e.moveIn();
    expect(await inn.cancel()).toBe('wiped');
    expect(w.srv.rows.size).toBe(0);
    expect(await store.getMeta('device')).toBeUndefined();
    // the server is busy
    w.srv.force.set('POST ', { status: 503, error: 'try_later' });
    const e2 = await w.mk(store);
    const b = await e2.moveIn();
    expect(b.state).toMatchObject({ phase: 'failed', reason: 'busy' });
    expect(await store.getMeta('device')).toBeUndefined();
    expect(await store.getMeta('move')).toBeUndefined();
  });

  it('a package that cannot be read (lost, hostile) still joins the account, without state, and says so', async () => {
    for (const how of ['lost', 'garbage'] as const) {
      const w = world();
      const a = await w.mkOld();
      const a2 = await w.mk();
      const inn = await a2.moveIn();
      const out = await a.e.moveOut();
      await out.start();
      await out.offer(inn.state.qr!);
      await until('compare', () => inn.state.phase === 'compare');
      await out.confirm();
      if (how === 'lost') w.srv.force.set('GET /package', { status: 404, error: 'not_found' });
      await inn.confirm();
      if (how === 'garbage') {
        const rid = [...w.srv.rows.keys()][0]!;
        await until('committed row', () => w.srv.rows.get(rid)?.state === 'committed');
        w.srv.rows.get(rid)!.pkg = b64(crypto.getRandomValues(new Uint8Array(200)));
      }
      await until('confirm', () => inn.state.phase === 'confirm');
      expect(inn.state.name).toBeUndefined();
      await inn.accept();
      expect(inn.state).toMatchObject({ phase: 'done', imported: false });
      expect(a2.sessionState).toBe('ready');
      expect(a2.listChats()).toEqual([]);
      expect(await a2.getProfile()).toBeUndefined();
      await a2.stop();
    }
  });

  it('declining at "continue as" keeps nothing: the engine says to erase the device', async () => {
    const w = world();
    const { a2, inn, out } = await w.pair();
    await out.confirm();
    await inn.confirm();
    await until('confirm', () => inn.state.phase === 'confirm');
    expect(await inn.cancel()).toBe('erase');
    expect(a2.listChats()).toEqual([]); // nothing was imported
  });
});

describe('fix round: the package read, restore keys, reload, tabs, answer checks', () => {
  const finishUp = async (w: ReturnType<typeof world>, arrange?: () => void) => {
    const p = await w.pair();
    await p.out.confirm();
    arrange?.();
    await p.inn.confirm();
    await until('moved', () => p.out.state.phase === 'moved');
    return p;
  };

  it('F1: 429 twice then 200, and 500 then 200: the package is read and imported', async () => {
    for (const plan of [[{ status: 429, error: 'rate_limited' }, { status: 429, error: 'rate_limited' }], [{ status: 500, error: 'internal' }], ['network' as const]]) {
      const w = world();
      const { inn, a2 } = await finishUp(w, () => w.srv.forceQueue.set('GET /package', [...plan]));
      await until('confirm', () => inn.state.phase === 'confirm', 15_000);
      expect(inn.state.name).toBe('Ann'); // the state was read although the first answers were refused
      expect(w.calls(/package/).length).toBe(plan.length + 1);
      await inn.accept();
      expect(inn.state).toMatchObject({ phase: 'done', imported: true });
      expect(a2.listChats()).toHaveLength(1);
      await a2.stop();
    }
  });

  it('F1: 404 means the package is gone (one try, no state); a server that keeps refusing is given up after a bounded number of tries', async () => {
    const w = world();
    const p = await finishUp(w, () => w.srv.force.set('GET /package', { status: 404, error: 'not_found' }));
    await until('confirm', () => p.inn.state.phase === 'confirm');
    expect(p.inn.state.name).toBeUndefined();
    expect(w.calls(/package/)).toHaveLength(1);
    const w2 = world();
    const q = await finishUp(w2, () => w2.srv.forceQueue.set('GET /package', Array.from({ length: 20 }, () => ({ status: 429, error: 'rate_limited' }))));
    await until('given up', () => q.inn.state.phase === 'confirm', 20_000);
    expect(q.inn.state.name).toBeUndefined();
    expect(w2.calls(/package/)).toHaveLength(8);
    await q.inn.accept();
    expect(q.inn.state).toMatchObject({ phase: 'done', imported: false });
  });

  it('F2: keys of an unfinished restore are never adopted or discarded by a move', async () => {
    const w = world();
    const store = new MemoryStore();
    const e = await w.mk(store);
    await e.internals.ctx.session.createKeys();
    const rec = (await store.getMeta('device')) as object;
    await store.apply([put('meta', { key: 'device', value: { ...rec, restoreSent: true } })]); // a restore request that may have landed
    const e2 = await w.mk(store);
    const inn = await e2.moveIn();
    expect(inn.state).toMatchObject({ phase: 'failed', reason: 'restore-pending' });
    expect(w.calls(/./)).toEqual([]);
    expect(await store.getMeta('device')).toBeDefined();
    await e2.internals.ctx.session.discardKeys(); // refuses silently while a restore may have landed
    expect(await store.getMeta('device')).toBeDefined();
    expect(e2.internals.ctx.session.hasKeys).toBe(true);
    // the same with restorePending
    await store.apply([put('meta', { key: 'device', value: { ...rec, restorePending: true } })]);
    const inn2 = await (await w.mk(store)).moveIn();
    expect(inn2.state.reason).toBe('restore-pending');
  });

  it('F3: a reload between the login and "Continue" shows the step again and imports; declining erases and deletes the stored package', async () => {
    const w = world();
    const { a2, inn, a } = await finishUp(w);
    await until('confirm', () => inn.state.phase === 'confirm');
    const store = a2.internals.ctx.o.store;
    expect(await store.getMeta('moveImport')).toBeDefined();
    inn.dispose();
    const re = await w.mk(store);
    expect(await re.movePending()).toBe(true);
    const again = await re.moveIn();
    expect(again.state).toMatchObject({ phase: 'confirm', name: 'Ann' });
    expect(re.listChats()).toEqual([]);
    await again.accept();
    expect(again.state).toMatchObject({ phase: 'done', imported: true });
    expect(re.getChat(a.chatId)).toBeDefined();
    expect(await store.getMeta('moveImport')).toBeUndefined();
    expect(await re.movePending()).toBe(false);
    await re.stop();
  });

  it('F3: declining after a reload deletes the stored package; a lost package shows the no-state step', async () => {
    const w = world();
    const { a2, inn } = await finishUp(w);
    await until('confirm', () => inn.state.phase === 'confirm');
    const store = a2.internals.ctx.o.store;
    inn.dispose();
    const again = await (await w.mk(store)).moveIn();
    expect(await again.cancel()).toBe('erase');
    expect(await store.getMeta('moveImport')).toBeUndefined();
    const w2 = world();
    const q = await finishUp(w2, () => w2.srv.force.set('GET /package', { status: 404, error: 'not_found' }));
    await until('confirm', () => q.inn.state.phase === 'confirm');
    q.inn.dispose();
    const lost = await (await w2.mk(q.a2.internals.ctx.o.store)).moveIn();
    expect(lost.state.phase).toBe('confirm');
    expect(lost.state.name).toBeUndefined();
  });

  it('F5: only one tab drives a move; a finished move seen from another tab offers no erase', async () => {
    const w = world();
    const store = new MemoryStore();
    const locks = new MemoryLocks();
    const tab1 = await w.mk(store, locks);
    const tab2 = await w.mk(store, locks);
    const inn = await tab1.moveIn();
    await expect(tab2.moveIn()).rejects.toMatchObject({ code: 'PASSIVE_TAB' });
    inn.dispose();
    const resumed = await tab2.moveIn(); // the first tab let go: the same request resumes
    expect(resumed.state.qr).toBe(inn.state.qr);
    resumed.dispose();
    // another tab finished the move first: finishMove says ALREADY_REGISTERED
    const w2 = world();
    const { a2, inn: i2, out } = await w2.pair();
    const real = a2.internals.ctx.session.finishMove.bind(a2.internals.ctx.session);
    a2.internals.ctx.session.finishMove = async (api) => {
      await real(api); // the other tab got there first (the device IS registered) ...
      throw new EngineError('ALREADY_REGISTERED'); // ... and this tab is told so
    };
    await out.confirm();
    await i2.confirm();
    await until('ended', () => i2.state.phase === 'failed');
    expect(i2.state.erase).toBeUndefined();
  });

  it('a double tap on "match" posts the answer once; a 409 on the answer counts as sent', async () => {
    const w = world();
    const { inn, out } = await w.pair();
    await Promise.all([inn.confirm(), inn.confirm()]);
    expect(w.calls(/answer/)).toHaveLength(1);
    await out.confirm();
    await until('moved', () => out.state.phase === 'moved');
    const w2 = world();
    const p = await w2.pair();
    w2.srv.force.set('POST /answer', { status: 409, error: 'bad_state' });
    await p.inn.confirm();
    expect(p.inn.state.phase).toBe('waiting'); // not a failure
    expect(w2.calls(/answer/)).toHaveLength(1);
  });

  it('an eOld that is not a point on the curve ends the new phone as refused and wipes it', async () => {
    const w = world();
    const a2 = await w.mk();
    const inn = await a2.moveIn();
    const qr = (await decodeQr(inn.state.qr!))!;
    const bad = new Uint8Array(65).fill(7);
    bad[0] = 4;
    w.srv.offerAs(b64(qr.rid), bad);
    await until('refused', () => inn.state.phase === 'failed');
    expect(inn.state.reason).toBe('refused');
    expect(a2.sessionState).toBe('unregistered');
    expect(await a2.internals.ctx.o.store.getMeta('device')).toBeUndefined();
    expect(w.calls(/answer/)).toEqual([]);
  });

  describe('the old side refuses a bad answer, each by itself, commits nothing and keeps running', () => {
    const cases: Record<string, (oldDev: { id: string; pub: Uint8Array; sign: (d: Uint8Array) => Promise<Uint8Array> }) => Promise<{ deviceId: Uint8Array; identityPub: Uint8Array; spkKeyId: number; spkPub: Uint8Array; spkSig: Uint8Array }>> = {
      'prekey id 0': async () => {
        const id = await generateIdentity(false);
        const dev = newUuid();
        const spk = await createSignedPrekey(id, uuidToBytes(dev), 0, false);
        return { deviceId: uuidToBytes(dev), identityPub: id.publicRaw, spkKeyId: 0, spkPub: spk.publicRaw, spkSig: spk.signature };
      },
      'the old device id': async (o) => {
        const id = await generateIdentity(false);
        const spk = await createSignedPrekey(id, uuidToBytes(o.id), 1, false);
        return { deviceId: uuidToBytes(o.id), identityPub: id.publicRaw, spkKeyId: 1, spkPub: spk.publicRaw, spkSig: spk.signature };
      },
      'the old identity key': async (o) => {
        // everything valid, signed by the OLD identity key itself: only "the new key is the old key" is wrong
        const dev = uuidToBytes(newUuid());
        const spk = (await generateIdentity(false)).publicRaw;
        const sig = await o.sign(concat(new TextEncoder().encode('spk-v1'), dev, Uint8Array.of(0, 0, 0, 1), spk));
        return { deviceId: dev, identityPub: o.pub, spkKeyId: 1, spkPub: spk, spkSig: sig };
      },
      'a bad prekey signature': async () => {
        const id = await generateIdentity(false);
        const dev = newUuid();
        const spk = await createSignedPrekey(id, uuidToBytes(dev), 1, false);
        const sig = spk.signature.slice();
        sig[5] ^= 1;
        return { deviceId: uuidToBytes(dev), identityPub: id.publicRaw, spkKeyId: 1, spkPub: spk.publicRaw, spkSig: sig };
      },
    };
    for (const [name, make] of Object.entries(cases)) {
      it(name, async () => {
        const w = world();
        const a = await w.mkOld();
        const a2 = await w.mk();
        const inn = await a2.moveIn();
        const out = await a.e.moveOut();
        await out.start();
        const qrText = inn.state.qr!;
        await out.offer(qrText);
        await until('compare', () => inn.state.phase === 'compare');
        const qr = (await decodeQr(qrText))!;
        const row = w.srv.rows.get(b64(qr.rid))!;
        const rec = (await a2.internals.ctx.o.store.getMeta('move')) as { ePriv: CryptoKey };
        const keys = await deriveMoveKeys(rec.ePriv, unb64(row.eOld!), qr.rid);
        const fields = await make({ id: a.deviceId, pub: a.e.internals.ctx.session.identityPub, sign: (d) => a.e.signWithIdentity(d) });
        row.state = 'answered';
        row.answer = b64(await sealAnswer(keys.kAns, qr.rid, fields as never)); // sealed under the right key: only its CONTENT is wrong
        await out.confirm();
        await until('refused', () => out.state.phase === 'failed');
        expect(out.state.reason).toBe('refused');
        expect(w.calls(/commit/)).toEqual([]);
        expect(w.srv.retired.size).toBe(0);
        await until('running again', () => a.e.connectionState === 'connected');
        inn.dispose();
        await a.e.stop();
      });
    }
  });
});
