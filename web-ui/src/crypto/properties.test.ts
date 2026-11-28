// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { randomBytes, toHex } from './bytes';
import { CryptoError } from './errors';
import { generateIdentity } from './identity';
import { ReceiverChain, SenderChain } from './senderkey';
import { openSkd, sealSkd } from './skd';
import { createSignedPrekey } from './identity';
import { openMessage, sealMessage } from './envelope';
import { makePair, open, seal } from './fixtures.test-util';

const RUNS = { numRuns: 20 };
const plain = fc.uint8Array({ minLength: 0, maxLength: 700 });

async function rejects(p: Promise<unknown>, code?: string): Promise<void> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CryptoError);
    if (code) expect((e as CryptoError).code).toBe(code);
    return;
  }
  throw new Error('expected rejection');
}

describe('properties (docs/ARCHITECTURE.md section 2 correctness gate)', () => {
  it('roundtrip', async () => {
    await fc.assert(
      fc.asyncProperty(plain, async (pt) => {
        const p = await makePair();
        expect(toHex(await open(p, await seal(p, pt)))).toBe(toHex(pt));
      }),
      RUNS,
    );
  });

  it('every single bit flip anywhere is rejected, and state is not corrupted', async () => {
    const p = await makePair();
    const env = await seal(p, new TextEncoder().encode('bit flip target'));
    for (let bit = 0; bit < env.length * 8; bit++) {
      const bad = env.slice();
      bad[bit >> 3]! ^= 1 << (bit & 7);
      await rejects(open(p, bad));
    }
    expect(new TextDecoder().decode(await open(p, env))).toBe('bit flip target');
  }, 60_000);

  it('random bit flips on random plaintexts rejected', async () => {
    await fc.assert(
      fc.asyncProperty(plain, fc.nat(), async (pt, r) => {
        const p = await makePair();
        const env = await seal(p, pt);
        const bit = r % (env.length * 8);
        const bad = env.slice();
        bad[bit >> 3]! ^= 1 << (bit & 7);
        await rejects(open(p, bad));
      }),
      RUNS,
    );
  });

  it('wrong chatId / clientMsgId / senderDev rejected', async () => {
    await fc.assert(
      fc.asyncProperty(plain, fc.constantFrom('chatId', 'clientMsgId', 'senderDev'), async (pt, field) => {
        const p = await makePair();
        const env = await seal(p, pt);
        await rejects(open(p, env, { ...p.ctx, [field]: randomBytes(16) }), 'AUTH_FAILED');
        expect(toHex(await open(p, env))).toBe(toHex(pt));
      }),
      RUNS,
    );
  });

  it('out-of-order delivery within the skip window succeeds', async () => {
    await fc.assert(
      fc.asyncProperty(fc.shuffledSubarray([...Array(16).keys()], { minLength: 1 }), async (order) => {
        const p = await makePair();
        const envs = [];
        for (let i = 0; i < 16; i++) envs.push(await seal(p, new Uint8Array([i])));
        for (const i of order) expect((await open(p, envs[i]!))[0]).toBe(i);
      }),
      { numRuns: 8 },
    );
  });

  it('skip of exactly 2000 ok, beyond rejected (state untouched)', async () => {
    const p = await makePair();
    for (let i = 0; i < 2000; i++) await p.sender.advance();
    const e2000 = await seal(p, new Uint8Array([1]));
    expect((await open(p, e2000))[0]).toBe(1);
    expect(p.receiver.skippedCount).toBe(2000);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2001, max: 0xfffffffe }), async (n) => {
        const q = await makePair();
        const far = SenderChain.fromState(q.sender.skId, n, randomBytes(32));
        const env = await sealMessage({ identityKey: q.id.privateKey, context: q.ctx, chain: far, plaintext: new Uint8Array(1) });
        await rejects(open(q, env), 'TOO_FAR_AHEAD');
        expect(q.receiver.next).toBe(0);
      }),
      RUNS,
    );
  }, 60_000);

  it('replay rejected (in order and out of order)', async () => {
    await fc.assert(
      fc.asyncProperty(plain, async (pt) => {
        const p = await makePair();
        const e0 = await seal(p, pt);
        const e1 = await seal(p, pt);
        await open(p, e1);
        await open(p, e0);
        await rejects(open(p, e0), 'REPLAY');
        await rejects(open(p, e1), 'REPLAY');
      }),
      RUNS,
    );
  });

  it('signature by a foreign IK rejected', async () => {
    await fc.assert(
      fc.asyncProperty(plain, async (pt) => {
        const p = await makePair();
        const other = await generateIdentity();
        const env = await seal(p, pt);
        await rejects(open(p, env, p.ctx, other.publicRaw), 'AUTH_FAILED');
        // and an attacker re-signing with their own key under the real sender's IK fails too
        const forger = { ...p, id: other };
        const env2 = await seal(forger, pt);
        await rejects(open(p, env2), 'AUTH_FAILED');
      }),
      RUNS,
    );
  });

  it('state serialisation roundtrip (sender and receiver, incl. skipped keys)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.shuffledSubarray([0, 1, 2, 3, 4, 5, 6, 7], { minLength: 1, maxLength: 6 }), async (order) => {
        const p = await makePair();
        const envs = [];
        for (let i = 0; i < 8; i++) envs.push(await seal(p, new Uint8Array([i])));
        const first = order[0]!;
        await open(p, envs[first]!);
        // sender state roundtrip continues the same chain
        const s2 = SenderChain.deserialize(p.sender.serialize());
        expect(toHex(s2.serialize())).toBe(toHex(p.sender.serialize()));
        // receiver state roundtrip keeps skipped keys and counters
        const bytes = p.receiver.serialize();
        const r2 = ReceiverChain.deserialize(bytes);
        expect(toHex(r2.serialize())).toBe(toHex(bytes));
        p.receiver = r2;
        for (const i of order.slice(1)) expect((await open(p, envs[i]!))[0]).toBe(i);
        await rejects(open(p, envs[first]!), 'REPLAY');
      }),
      { numRuns: 8 },
    );
    // corrupt state rejected
    await rejects(Promise.resolve().then(() => ReceiverChain.deserialize(new Uint8Array(10))), 'MALFORMED');
    const good = (await makePair()).receiver.serialize();
    await rejects(Promise.resolve().then(() => ReceiverChain.deserialize(good.subarray(0, good.length - 1))), 'MALFORMED');
    await rejects(Promise.resolve().then(() => SenderChain.deserialize(new Uint8Array(42))), 'UNSUPPORTED');
  });

  it('removed member cannot decrypt after rotation', async () => {
    const sender = await generateIdentity();
    const remaining = await generateIdentity();
    const ctx = { chatId: randomBytes(16), senderDev: randomBytes(16), clientMsgId: randomBytes(16) };
    const devR = randomBytes(16);
    const spk = await createSignedPrekey(remaining, devR, 1);
    const distribute = async (chain: SenderChain) => {
      const s = chain.snapshot();
      return sealSkd({ senderIdentityKey: sender.privateKey, chatId: ctx.chatId, senderDev: ctx.senderDev, recipientDev: devR, recipientIkPub: remaining.publicRaw,
        recipientSpkId: 1, recipientSpkPub: spk.publicRaw, recipientSpkSig: spk.signature, skId: s.skId, nStart: s.n, ck: s.ck });
    };
    const open1 = (wire: Uint8Array) =>
      openSkd({ recipientSpkPrivateKey: spk.privateKey, recipientSpkPub: spk.publicRaw, recipientSpkId: 1, recipientDev: devR, senderIkPub: sender.publicRaw, expectedChatId: ctx.chatId, expectedSenderDev: ctx.senderDev, wire });

    // epoch 1: both "removed" (R) and remaining (K) hold the old chain
    const old = SenderChain.create();
    const oldSnap = old.snapshot();
    const removedChain = ReceiverChain.create(oldSnap.skId, oldSnap.n, oldSnap.ck);
    const e1 = await sealMessage({ identityKey: sender.privateKey, context: ctx, chain: old, plaintext: new Uint8Array([1]) });
    expect((await openMessage({ senderIkPub: sender.publicRaw, context: ctx, chain: removedChain, envelope: e1 }))[0]).toBe(1);

    // rotation: new chain distributed only to the remaining member
    const rotated = SenderChain.create();
    const got = await open1(await distribute(rotated));
    const keeper = ReceiverChain.create(got.skId, got.nStart, got.ck);
    const ctx2 = { ...ctx, clientMsgId: randomBytes(16) };
    const e2 = await sealMessage({ identityKey: sender.privateKey, context: ctx2, chain: rotated, plaintext: new Uint8Array([2]) });
    expect((await openMessage({ senderIkPub: sender.publicRaw, context: ctx2, chain: keeper, envelope: e2 }))[0]).toBe(2);
    // removed member: old chain has a different skId
    await rejects(openMessage({ senderIkPub: sender.publicRaw, context: ctx2, chain: removedChain, envelope: e2 }), 'SENDER_KEY_MISMATCH');
    // even forcing the new skId onto the old chain key, AEAD fails (cannot derive the new keys)
    const forced = ReceiverChain.create(rotated.skId, 0, oldSnap.ck);
    await rejects(openMessage({ senderIkPub: sender.publicRaw, context: ctx2, chain: forced, envelope: e2 }), 'AUTH_FAILED');
  });
});
