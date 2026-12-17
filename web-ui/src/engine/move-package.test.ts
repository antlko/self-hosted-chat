// @vitest-environment node
/** The package of a QR move: what it contains, what it never contains, and that the NEW device refuses everything hostile (docs/PROTOCOL.md 16.2). */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { type Identity, ReceiverChain, SenderChain, generateIdentity, sign } from '../crypto';
import { concat, fromBase64Url, randomBytes, toBase64Url } from '../crypto/bytes';
import { buildMoveLinkBytes, moveLinkSigInput } from '../crypto/move';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { MAX_CHAINS, MAX_CONTACTS, MAX_MEMBERS_PER_CHAT, type MovePackage, buildPackage, decodeContainer, encodeContainer, parseJson, parsePackage, readChains, toJson, trimChainState } from './move/package';
import { addPeer } from './peer.test-util';
import { newUuid, uuidToBytes } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function oldDevice() {
  const be = new FakeBackend();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5 });
  await e.onboard({ setupToken: 't' });
  await e.setProfile({ name: 'Ann' });
  const chatId = await e.createChat('group', 'Team');
  const peer = await addPeer(e, chatId, { trust: 'verified' });
  await peer.installChain();
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(30);
  const ctx = e.internals.ctx;
  return { be, e, ctx, chatId, peer };
}

/** A well-formed package for a (userId, newDevice, ikNew) the NEW device will check it against. */
async function validPackage(): Promise<{ pkg: MovePackage; expected: { userId: string; deviceId: string; identityPub: Uint8Array }; oldIk: Identity }> {
  const oldIk = await generateIdentity(false);
  const newIk = await generateIdentity(false);
  const userId = newUuid();
  const newDev = newUuid();
  const link = buildMoveLinkBytes({ userId: uuidToBytes(userId), oldDeviceId: uuidToBytes(newUuid()), newDeviceId: uuidToBytes(newDev), ikNew: newIk.publicRaw, ts: Date.now() });
  const linkSig = await sign(oldIk.privateKey, moveLinkSigInput(link));
  const peerIk = await generateIdentity(false);
  const peerId = newUuid();
  const chatId = newUuid();
  const dev = newUuid();
  const chain = ReceiverChain.create(7, 3, randomBytes(32));
  const plain = concat(new Uint8Array(8), chain.serialize());
  const pkg: MovePackage = {
    ts: Date.now(),
    oldIk: oldIk.publicRaw,
    link,
    linkSig,
    profile: { name: 'Ann' },
    prefs: { lang: 'ru' },
    contacts: [{ userId: peerId, deviceId: dev, identityPub: peerIk.publicRaw, trust: 'verified', firstSeenAt: 1, name: 'Bob' }],
    chats: [{ chatId, kind: 'group', name: 'G', role: 'admin', createdAt: 1, joinedSeq: 0, serverLastSeq: 5, cursor: 5, readSeq: 5, lastActivityTs: 9, trustedUsers: [userId, peerId] }],
    members: [{ chatId, userId: peerId, deviceId: dev, identityPub: peerIk.publicRaw, role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }],
    archived: [],
    vouches: [],
    chains: [{ chatId, dev, skId: 7, plain }],
  };
  return { pkg, expected: { userId, deviceId: newDev, identityPub: newIk.publicRaw }, oldIk };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any; // the hostile documents below are deliberately shapeless
const container = (j: unknown): Promise<Uint8Array> => encodeContainer(JSON.stringify(j));

describe('what the package carries', () => {
  it('moves profile, contacts with their trust, chats, members, trust-in-chat and the peers receiver chains; nothing else', async () => {
    const { e, ctx, chatId, peer } = await oldDevice();
    await e.sendText(chatId, 'a secret message'); // creates the own sender chain, an outbox row and (after the ack) a stored message
    await until('sent', () => ctx.outbox.size === 0);
    const chains = await readChains(ctx, new Set([chatId]));
    const s = ctx.session;
    const pkg = await buildPackage(ctx, { oldIk: s.identityPub, link: new Uint8Array(123), linkSig: new Uint8Array(64), prefs: { lang: 'uk' }, avatars: true, skipped: 2000, ts: 1 }, chains);
    const j = JSON.parse(toJson(pkg)) as Record<string, unknown>;
    expect(Object.keys(j).sort()).toEqual(['archived', 'chains', 'chats', 'contacts', 'link', 'linkSig', 'members', 'oldIk', 'prefs', 'profile', 'ts', 'v', 'vouches']);
    expect(j.profile).toEqual({ name: 'Ann' });
    const contacts = j.contacts as { userId: string; trust: string }[];
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ userId: peer.userId, trust: 'verified' });
    expect((j.chats as { chatId: string }[]).map((c) => c.chatId)).toEqual([chatId]);
    // exactly the peer's chain; the own sender chain, messages, outbox and drafts are not in it
    const cs = j.chains as { dev: string; skId: number }[];
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ dev: peer.deviceId, skId: peer.skId });
    expect(cs.some((c) => c.dev === s.deviceId)).toBe(false);
    const text = JSON.stringify(j);
    expect(text).not.toContain('a secret message');
    for (const bad of ['sender:', 'outbox', 'envelope', 'clientMsgId', 'draft', 'spk', 'privateKey', 'highwater', 'push', 'lockState', 'ldk']) expect(text).not.toContain(bad);
    expect(Object.keys((j.chats as object[])[0]!).sort()).toEqual(['chatId', 'cursor', 'createdAt', 'joinedSeq', 'kind', 'lastActivityTs', 'name', 'readSeq', 'role', 'serverLastSeq', 'trustedUsers'].sort());
    await e.stop();
  });

  it("carries each contact's announced app version (tag, build, time), and an older package without it still reads", async () => {
    const { e, ctx, peer } = await oldDevice();
    const ct = ctx.contacts.get(peer.userId)!;
    ctx.contacts.set(peer.userId, { ...ct, app: 'v1.17.3', appBuild: 'a1b2c3d4', appAt: 1234 });
    const chains = await readChains(ctx, new Set([...ctx.chats.keys()]));
    const pkg = await buildPackage(ctx, { oldIk: ctx.session.identityPub, link: new Uint8Array(123), linkSig: new Uint8Array(64), prefs: {}, avatars: true, skipped: 2000, ts: 1 }, chains);
    const j = JSON.parse(toJson(pkg)) as { contacts: Record<string, unknown>[] };
    expect(j.contacts[0]).toMatchObject({ app: 'v1.17.3', appBuild: 'a1b2c3d4', appAt: 1234 });
    const back = parseJson(toJson(pkg));
    expect(back.contacts[0]).toMatchObject({ app: 'v1.17.3', appBuild: 'a1b2c3d4', appAt: 1234 });
    // a build or a time without a tag is dropped, never invented into a version
    const orphan = JSON.parse(toJson(pkg)) as { contacts: Record<string, unknown>[] };
    delete orphan.contacts[0]!.app;
    expect(parseJson(JSON.stringify(orphan)).contacts[0]).not.toHaveProperty('appBuild');
    expect(parseJson(JSON.stringify(orphan)).contacts[0]).not.toHaveProperty('appAt');
    delete j.contacts[0]!.app;
    delete j.contacts[0]!.appBuild;
    delete j.contacts[0]!.appAt;
    const old = parseJson(JSON.stringify(j));
    expect(old.contacts[0]!.app).toBeUndefined();
    await e.stop();
  });

  it('only ACTIVE chats move; a left chat and its members/contacts stay behind', async () => {
    const { e, ctx, chatId } = await oldDevice();
    const other = await e.createChat('group', 'Old');
    const p2 = await addPeer(e, other);
    await ctx.chatsvc.markClosed(other, 'left');
    const pkg = await buildPackage(ctx, { oldIk: ctx.session.identityPub, link: new Uint8Array(123), linkSig: new Uint8Array(64), prefs: {}, avatars: true, skipped: 2000, ts: 1 }, []);
    expect(pkg.chats.map((c) => c.chatId)).toEqual([chatId]);
    expect(pkg.members.some((m) => m.chatId === other)).toBe(false);
    expect(pkg.contacts.some((c) => c.userId === p2.userId)).toBe(false);
    await e.stop();
  });

  it('drops photos on request and trims the skipped keys of a chain to the newest ones', async () => {
    const chain = ReceiverChain.create(1, 0, randomBytes(32));
    const sender = SenderChain.create();
    void sender;
    const st = chain.serialize();
    expect(trimChainState(st, 5)).toEqual(st); // nothing to trim
    // fabricate a state with 10 skipped entries (n = 0..9, next = 10)
    const out = new Uint8Array(46 + 10 * 44);
    out.set(st.subarray(0, 46));
    const dv = new DataView(out.buffer);
    dv.setUint32(6, 10);
    dv.setUint32(42, 10);
    for (let i = 0; i < 10; i++) {
      dv.setUint32(46 + i * 44, i);
      out.fill(i + 1, 46 + i * 44 + 12, 46 + i * 44 + 44);
    }
    const t = trimChainState(out, 3);
    expect(new DataView(t.buffer).getUint32(42)).toBe(3);
    expect(t.length).toBe(46 + 3 * 44);
    expect([0, 1, 2].map((i) => new DataView(t.buffer).getUint32(46 + i * 44))).toEqual([7, 8, 9]); // the newest
    ReceiverChain.deserialize(t).destroy(); // still a valid chain
    expect(new DataView(trimChainState(out, 0).buffer).getUint32(42)).toBe(0);
  });
});

describe('the NEW device treats the package as untrusted', () => {
  it('accepts a well-formed package, compressed or not, and only for the account/device/key the link names', async () => {
    const { pkg, expected } = await validPackage();
    const c = await encodeContainer(toJson(pkg));
    const back = await parsePackage(c, expected);
    expect(back).not.toBeNull();
    expect(back!.profile).toEqual({ name: 'Ann' });
    expect(back!.contacts[0]!.trust).toBe('verified');
    expect(back!.chains).toHaveLength(1);
    expect(await parsePackage(concat(Uint8Array.of(0), new TextEncoder().encode(toJson(pkg))), expected)).not.toBeNull(); // raw container
    // another account, device or key: refused (the link names exactly this phone)
    expect(await parsePackage(c, { ...expected, userId: newUuid() })).toBeNull();
    expect(await parsePackage(c, { ...expected, deviceId: newUuid() })).toBeNull();
    expect(await parsePackage(c, { ...expected, identityPub: (await generateIdentity(false)).publicRaw })).toBeNull();
  });

  it('refuses a link not signed by the key the package carries, and a non-move or wrong-length link', async () => {
    const { pkg, expected } = await validPackage();
    const other = await generateIdentity(false);
    expect(await parsePackage(await encodeContainer(toJson({ ...pkg, oldIk: other.publicRaw })), expected)).toBeNull();
    const bad = pkg.linkSig.slice();
    bad[3] ^= 1;
    expect(await parsePackage(await encodeContainer(toJson({ ...pkg, linkSig: bad })), expected)).toBeNull();
    const recovery = pkg.link.slice();
    recovery[1] = 2;
    expect(await parsePackage(await encodeContainer(toJson({ ...pkg, link: recovery })), expected)).toBeNull();
  });

  it('refuses invalid points, ids, sizes, counts, unknown trust levels, duplicates and dangling references', async () => {
    const { pkg, expected } = await validPackage();
    const base = JSON.parse(toJson(pkg)) as Record<string, Loose>;
    const variants: Record<string, (j: Record<string, Loose>) => void> = {
      'contact key off the curve': (j) => (j.contacts[0].identityPub = toBase64Url(concat(Uint8Array.of(4), new Uint8Array(64).fill(1)))),
      'member key off the curve': (j) => (j.members[0].identityPub = toBase64Url(concat(Uint8Array.of(4), new Uint8Array(64).fill(1)))),
      'contact key of the wrong length': (j) => (j.contacts[0].identityPub = toBase64Url(new Uint8Array(64))),
      'old identity key off the curve': (j) => (j.oldIk = toBase64Url(concat(Uint8Array.of(4), new Uint8Array(64).fill(1)))),
      'bad contact uuid': (j) => (j.contacts[0].userId = 'not-a-uuid'),
      'upper-case uuid': (j) => (j.contacts[0].deviceId = j.contacts[0].deviceId.toUpperCase()),
      'bad chat uuid': (j) => (j.chats[0].chatId = '../etc/passwd'),
      'name too long': (j) => (j.contacts[0].name = 'x'.repeat(201)),
      'chat name too long': (j) => (j.chats[0].name = 'x'.repeat(201)),
      'profile name empty': (j) => (j.profile.name = ''),
      'profile name too long': (j) => (j.profile.name = 'x'.repeat(201)),
      'avatar is not a JPEG': (j) => (j.profile.avatar = 'AAAAAAAAAAAAAAAA'),
      'avatar huge': (j) => (j.contacts[0].avatar = 'A'.repeat(30_000)),
      'unknown trust level': (j) => (j.contacts[0].trust = 'god'),
      'app version with markup': (j) => (j.contacts[0].app = '<b>v1</b>'),
      'app version too long': (j) => (j.contacts[0].app = 'v'.repeat(33)),
      'app build with a space': (j) => ((j.contacts[0].app = 'v1.2.3'), (j.contacts[0].appBuild = 'a b')),
      'app time as a string': (j) => ((j.contacts[0].app = 'v1.2.3'), (j.contacts[0].appAt = 'now')),
      'unknown chat kind': (j) => (j.chats[0].kind = 'channel'),
      'unknown role': (j) => (j.chats[0].role = 'owner'),
      'negative seq': (j) => (j.chats[0].cursor = -1),
      'fractional seq': (j) => (j.chats[0].cursor = 1.5),
      'seq beyond 2^53': (j) => (j.chats[0].cursor = 2 ** 60),
      'seq as string': (j) => (j.chats[0].cursor = '5'),
      'too many contacts': (j) => (j.contacts = Array.from({ length: MAX_CONTACTS + 1 }, () => j.contacts[0])),
      'duplicate contact': (j) => j.contacts.push({ ...j.contacts[0] }),
      'duplicate chat': (j) => j.chats.push({ ...j.chats[0] }),
      'duplicate member': (j) => j.members.push({ ...j.members[0] }),
      'member of an unknown chat': (j) => (j.members[0].chatId = newUuid()),
      'too many members in a chat': (j) => (j.members = Array.from({ length: MAX_MEMBERS_PER_CHAT + 1 }, () => ({ ...j.members[0], userId: newUuid() }))),
      'chain of an unknown chat': (j) => (j.chains[0].chatId = newUuid()),
      'chain state too short': (j) => (j.chains[0].state = toBase64Url(new Uint8Array(20))),
      'chain state with a wrong count': (j) => {
        const b = fromBase64Url(j.chains[0].state);
        new DataView(b.buffer).setUint32(8 + 42, 5);
        j.chains[0].state = toBase64Url(b);
      },
      'chain state is garbage of the right size': (j) => (j.chains[0].state = toBase64Url(new Uint8Array(8 + 46).fill(0xff))),
      'chain installedAt beyond 2^53': (j) => {
        const b = fromBase64Url(j.chains[0].state);
        b.fill(0xff, 0, 8);
        j.chains[0].state = toBase64Url(b);
      },
      'four chains of one sender': (j) => {
        for (let i = 0; i < 3; i++) j.chains.push({ ...j.chains[0], skId: 100 + i });
      },
      'duplicate chain': (j) => j.chains.push({ ...j.chains[0] }),
      'too many chains': (j) => (j.chains = Array.from({ length: MAX_CHAINS + 1 }, () => j.chains[0])),
      'archived chat unknown': (j) => (j.archived = [newUuid()]),
      'vouch with a bad key': (j) => (j.vouches = [['x', { fp: 'a', by: newUuid() }]]),
      'prefs value not simple': (j) => (j.prefs.lang = '<script>'),
      'prefs value too long': (j) => (j.prefs.theme = 'x'.repeat(17)),
      'version 2': (j) => (j.v = 2),
      'prefs missing': (j) => delete j.prefs,
      'contacts not an array': (j) => (j.contacts = {}),
      'a joinProof of 100 KB': (j) => (j.members[0].joinProof = toBase64Url(new Uint8Array(100_000))),
      'left not a boolean': (j) => (j.members[0].left = 'no'),
    };
    for (const [name, mutate] of Object.entries(variants)) {
      const j = JSON.parse(JSON.stringify(base)) as Record<string, Loose>;
      mutate(j);
      expect(await parsePackage(await container(j), expected), name).toBeNull();
    }
    // the unmodified one is fine (the variants above fail because of their mutation, not the harness)
    expect(await parsePackage(await container(base), expected)).not.toBeNull();
  });

  it('drops unknown fields (they are never copied into the state) and survives __proto__ keys', async () => {
    const { pkg, expected } = await validPackage();
    const j = JSON.parse(toJson(pkg)) as Record<string, Loose>;
    j.evil = { x: 1 };
    j.contacts[0].spk = { pub: 'x' };
    j.contacts[0].rotateOwed = ['a'];
    j.chats[0].unread = 99;
    j.chats[0].state = 'left';
    j.members[0].extra = 1;
    j.prefs.other = 'x';
    const parsed = await parsePackage(await encodeContainer(JSON.stringify(j).replace('"evil"', '"__proto__"')), expected);
    expect(parsed).not.toBeNull();
    const out = JSON.parse(toJson(parsed!)) as Record<string, Loose>;
    expect(out.evil).toBeUndefined();
    expect(Object.keys(out.contacts[0]).sort()).toEqual(['deviceId', 'firstSeenAt', 'identityPub', 'name', 'trust', 'userId']);
    expect(out.chats[0].unread).toBeUndefined();
    expect(out.chats[0].state).toBeUndefined();
    expect(Object.keys(out.members[0])).not.toContain('extra');
    expect(out.prefs).toEqual({ lang: 'ru' });
    expect(({} as Record<string, unknown>).x).toBeUndefined(); // no prototype pollution
  });

  it('refuses a broken or hostile container: unknown format byte, bad JSON, bad UTF-8, a deflate bomb, absurd size', async () => {
    const { pkg, expected } = await validPackage();
    const json = new TextEncoder().encode(toJson(pkg));
    expect(await parsePackage(concat(Uint8Array.of(9), json), expected)).toBeNull();
    expect(await parsePackage(concat(Uint8Array.of(0), new TextEncoder().encode('{"v":1')), expected)).toBeNull();
    expect(await parsePackage(concat(Uint8Array.of(0), Uint8Array.of(0xff, 0xfe, 0xfd)), expected)).toBeNull();
    expect(await parsePackage(new Uint8Array(0), expected)).toBeNull();
    expect(await parsePackage(Uint8Array.of(0), expected)).toBeNull();
    expect(await parsePackage(concat(Uint8Array.of(1), Uint8Array.of(1, 2, 3, 4)), expected)).toBeNull(); // not deflate
    // 40 MiB of zeros deflates to a few KB: must be refused while inflating, not after
    const z = new Blob([new Uint8Array(40 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bomb = new Uint8Array(await new Response(z).arrayBuffer());
    expect(bomb.length).toBeLessThan(100_000);
    expect(await decodeContainer(concat(Uint8Array.of(1), bomb))).toBeNull();
    expect(await parsePackage(concat(Uint8Array.of(1), bomb), expected)).toBeNull();
  });

  it('parseJson alone refuses a structurally wrong document', () => {
    expect(() => parseJson('null')).toThrow();
    expect(() => parseJson('[]')).toThrow();
    expect(() => parseJson('{"v":1}')).toThrow();
  });
});

describe('container', () => {
  it('compresses when that clearly helps and round-trips', async () => {
    const { pkg } = await validPackage();
    const big = { ...pkg, contacts: Array.from({ length: 200 }, (_, i) => ({ ...pkg.contacts[0]!, userId: newUuid(), name: 'Contact ' + i })) };
    const json = toJson(big);
    const c = await encodeContainer(json);
    expect(c[0]).toBe(1);
    expect(c.length).toBeLessThan(json.length * 0.9);
    expect(await decodeContainer(c)).toBe(json);
    const tiny = await encodeContainer('{"v":1}');
    expect(tiny[0]).toBe(0);
  });
});

describe('the inflate cap is enforced while streaming', () => {
  it('a 150 MiB bomb is cancelled long before it is fully inflated', async () => {
    const z = new Blob([new Uint8Array(150 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bomb = new Uint8Array(await new Response(z).arrayBuffer());
    const Real = globalThis.DecompressionStream;
    let produced = 0;
    class Counting {
      readable: ReadableStream<Uint8Array>;
      writable: WritableStream<Uint8Array>;
      constructor(f: CompressionFormat) {
        const real = new Real(f);
        this.writable = real.writable as WritableStream<Uint8Array>;
        this.readable = (real.readable as ReadableStream<Uint8Array>).pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, ctl) {
              produced += chunk.length;
              ctl.enqueue(chunk);
            },
          }),
        );
      }
    }
    (globalThis as { DecompressionStream: unknown }).DecompressionStream = Counting;
    try {
      expect(await decodeContainer(concat(Uint8Array.of(1), bomb))).toBeNull();
    } finally {
      (globalThis as { DecompressionStream: unknown }).DecompressionStream = Real;
    }
    expect(produced).toBeGreaterThan(32 * 1024 * 1024); // it did read past the cap ...
    expect(produced).toBeLessThan(100 * 1024 * 1024); // ... and stopped long before the 150 MiB
  });
});
