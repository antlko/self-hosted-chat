// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { randomBytes, toHex } from './bytes';
import { CryptoError } from './errors';
import { decodeInvite, encodeInvite, inviteMatchesIdentity, verifyJoinProof, joinProof } from './invite';
import { generateIdentity, fingerprint, createSignedPrekey, verifySignedPrekey } from './identity';
import { CHUNK_CT_SIZE, CHUNK_SIZE, decryptChunk, decryptMedia, encryptChunk, encryptMedia } from './media';
import { pad, unpad } from './padding';
import { makePair, open, seal } from './fixtures.test-util';
import { safetyNumber } from './safety';
import { unwrapLdk, wrapLdk } from './ldk';
import { ctEqual } from './bytes';
import { openSkd, sealSkd } from './skd';
import { ReceiverChain, installSkd, shouldInstallSkd } from './senderkey';
import { utf8, pattern } from './helpers.test-util';

async function typed(p: Promise<unknown>, code?: string) {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(CryptoError);
  if (code) expect((e as CryptoError).code).toBe(code);
}

describe('envelope edge cases', () => {
  const overhead = 10 + 16 + 64;
  it.each([
    [0, 256], [1, 256], [255, 256], [256, 512], [257, 512], [511, 512], [512, 768],
  ])('plaintext %i bytes -> padded %i bytes', async (len, padded) => {
    const p = await makePair();
    const pt = pattern(len);
    const env = await seal(p, pt);
    expect(env.length).toBe(overhead + padded);
    expect(toHex(await open(p, env))).toBe(toHex(pt));
  });

  it('1 MiB message', async () => {
    const p = await makePair();
    const pt = pattern(1024 * 1024);
    expect(toHex(await open(p, await seal(p, pt)))).toBe(toHex(pt));
  });

  it('unicode', async () => {
    const p = await makePair();
    const s = JSON.stringify({ v: 1, t: 'text', body: 'Привіт 👋🏽 世界 é \u0000 ‮' });
    expect(new TextDecoder().decode(await open(p, await seal(p, utf8(s))))).toBe(s);
  });

  it('truncated / extended / garbage envelopes give typed errors', async () => {
    const p = await makePair();
    const env = await seal(p, utf8('x'));
    for (const bad of [
      new Uint8Array(0), env.slice(0, 9), env.slice(0, env.length - 1), env.slice(1),
      new Uint8Array([...env, 0]), new Uint8Array([...env.slice(0, 74), ...new Uint8Array(256), ...env.slice(74)]),
      randomBytes(env.length), env.slice(0, 10 + 256 + 64),
    ]) await typed(open(p, bad));
    expect(toHex(await open(p, env))).toBe(toHex(utf8('x')));
  });

  it('non-Uint8Array / wrong-length inputs are typed errors, never raw throws', async () => {
    const p = await makePair();
    await typed(open(p, 'nope' as unknown as Uint8Array));
    await typed(open(p, new Uint8Array(400), { ...p.ctx, chatId: new Uint8Array(15) }, p.id.publicRaw), 'MALFORMED');
    await typed(open(p, new Uint8Array(400), p.ctx, new Uint8Array(64)), 'MALFORMED');
    await typed(seal(p, null as unknown as Uint8Array));
    await typed(seal(p, utf8('x'), { ...p.ctx, senderDev: new Uint8Array(3) }), 'MALFORMED');
    await typed(seal(p, new Uint8Array(4 * 1024 * 1024 + 1)), 'MALFORMED');
  });

  it('pad/unpad reject malformed padding', () => {
    expect(() => unpad(new Uint8Array(256))).toThrow(CryptoError);
    expect(() => unpad(new Uint8Array(255))).toThrow(CryptoError);
    const p = pad(utf8('abc'));
    p[255] = 1;
    expect(() => unpad(p)).toThrow(CryptoError);
  });
});

describe('media', () => {
  const key = randomBytes(32), prefix = randomBytes(8);
  it('roundtrip for boundary sizes', async () => {
    for (const n of [0, 1, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 3 * CHUNK_SIZE]) {
      const d = pattern(n);
      const ct = await encryptMedia(key, prefix, d);
      expect(toHex(await decryptMedia(key, prefix, ct))).toBe(toHex(d));
    }
  });
  it('tamper, truncation at boundary, reorder, extension, final-flag swap rejected', async () => {
    const ct = await encryptMedia(key, prefix, pattern(3 * CHUNK_SIZE + 10));
    const c = (i: number) => ct.subarray(i * CHUNK_CT_SIZE, Math.min((i + 1) * CHUNK_CT_SIZE, ct.length));
    await typed(decryptMedia(key, prefix, ct.subarray(0, 3 * CHUNK_CT_SIZE)), 'AUTH_FAILED');
    await typed(decryptMedia(key, prefix, new Uint8Array([...c(1), ...c(0), ...c(2), ...c(3)])), 'AUTH_FAILED');
    await typed(decryptMedia(key, prefix, new Uint8Array([...ct, ...new Uint8Array(20)])));
    const flipped = ct.slice(); flipped[CHUNK_CT_SIZE + 5]! ^= 1;
    await typed(decryptMedia(key, prefix, flipped), 'AUTH_FAILED');
    await typed(decryptMedia(randomBytes(32), prefix, ct), 'AUTH_FAILED');
    // a non-final chunk presented as final (and vice versa) fails
    await typed(decryptChunk(key, prefix, 0, true, c(0)), 'AUTH_FAILED');
    await typed(decryptChunk(key, prefix, 3, false, c(3)), 'MALFORMED');
    await typed(encryptChunk(key, prefix, 0, false, new Uint8Array(5)), 'MALFORMED');
    await typed(decryptMedia(key, prefix, new Uint8Array(3)), 'MALFORMED');
    // non-final chunk with short ciphertext is rejected by size, even with a would-be valid tag
    const short = await encryptChunk(key, prefix, 0, true, new Uint8Array(100));
    await typed(decryptChunk(key, prefix, 0, false, short), 'MALFORMED');
  });
});

describe('SKD / prekeys', () => {
  it('rejects tampered, misaddressed and badly-signed prekeys', async () => {
    const s = await generateIdentity(), r = await generateIdentity();
    const devS = randomBytes(16), devR = randomBytes(16), chatId = randomBytes(16);
    const spk = await createSignedPrekey(r, devR, 3);
    expect(await verifySignedPrekey(r.publicRaw, devR, 3, spk.publicRaw, spk.signature)).toBe(true);
    expect(await verifySignedPrekey(s.publicRaw, devR, 3, spk.publicRaw, spk.signature)).toBe(false);
    expect(await verifySignedPrekey(r.publicRaw, randomBytes(16), 3, spk.publicRaw, spk.signature)).toBe(false);
    const base = { senderIdentityKey: s.privateKey, chatId, senderDev: devS, recipientDev: devR, recipientIkPub: r.publicRaw, recipientSpkId: 3,
      recipientSpkPub: spk.publicRaw, recipientSpkSig: spk.signature, skId: 9, nStart: 0, ck: randomBytes(32) };
    await typed(sealSkd({ ...base, recipientSpkSig: new Uint8Array(64) }), 'AUTH_FAILED');
    const wire = await sealSkd(base);
    const o = { recipientSpkPrivateKey: spk.privateKey, recipientSpkPub: spk.publicRaw, recipientSpkId: 3, recipientDev: devR, senderIkPub: s.publicRaw, expectedChatId: chatId, expectedSenderDev: devS, wire };
    expect(toHex((await openSkd(o)).ck)).toBe(toHex(base.ck));
    await typed(openSkd({ ...o, recipientDev: randomBytes(16) }));
    await typed(openSkd({ ...o, recipientSpkId: 4 }));
    await typed(openSkd({ ...o, senderIkPub: r.publicRaw }), 'AUTH_FAILED');
    // validly signed SKD claiming another chat / sender device is rejected
    await typed(openSkd({ ...o, expectedChatId: randomBytes(16) }), 'MALFORMED');
    await typed(openSkd({ ...o, expectedSenderDev: randomBytes(16) }), 'MALFORMED');
    await typed(openSkd({ ...o, wire: wire.subarray(1) }), 'MALFORMED');
    for (let i = 0; i < wire.length; i += 3) {
      const bad = wire.slice(); bad[i]! ^= 0x80;
      await typed(openSkd({ ...o, wire: bad }));
    }
  });
});

describe('SKD rewind protection', () => {
  it('re-delivered old SKD does not reopen consumed counters', async () => {
    const ck = randomBytes(32);
    const chain = ReceiverChain.create(5, 0, ck);
    const d = await chain.exclusive(() => chain.derive(3, 0));
    d.commit(); // next = 4
    expect(shouldInstallSkd(chain, { skId: 5, nStart: 0 })).toBe(false);
    expect(shouldInstallSkd(chain, { skId: 5, nStart: 4 })).toBe(false);
    expect(shouldInstallSkd(chain, { skId: 5, nStart: 5 })).toBe(true);
    expect(shouldInstallSkd(chain, { skId: 6, nStart: 0 })).toBe(true);
    expect(shouldInstallSkd(undefined, { skId: 5, nStart: 0 })).toBe(true);
    expect(() => installSkd(chain, { skId: 5, nStart: 0, ck })).toThrow(CryptoError);
    expect(installSkd(chain, { skId: 5, nStart: 9, ck }).next).toBe(9);
  });
});

describe('invite, proof, safety number, LDK, compare', () => {
  it('invite roundtrip and strict decoding', async () => {
    const ik = await generateIdentity();
    const fp = await fingerprint(ik.publicRaw);
    const inv = { inviteId: randomBytes(16), secret: randomBytes(16), fpPrefix: fp.slice(0, 16) };
    const code = encodeInvite(inv);
    expect(code).toHaveLength(64);
    const d = decodeInvite(code);
    expect(toHex(d.secret)).toBe(toHex(inv.secret));
    expect(await inviteMatchesIdentity(d, ik.publicRaw)).toBe(true);
    expect(await inviteMatchesIdentity(d, (await generateIdentity()).publicRaw)).toBe(false);
    for (const bad of ['', code.slice(1), code + 'A', code.replace(/^./, '!'), code.slice(0, 63) + '=']) expect(() => decodeInvite(bad)).toThrow(CryptoError);
    const fpB = randomBytes(32), chat = randomBytes(16);
    const proof = await joinProof(inv.secret, inv.inviteId, chat, fpB);
    expect(await verifyJoinProof(proof, inv.secret, inv.inviteId, chat, fpB)).toBe(true);
    expect(await verifyJoinProof(proof, inv.secret, inv.inviteId, randomBytes(16), fpB)).toBe(false);
    expect(await verifyJoinProof(proof.slice(1), inv.secret, inv.inviteId, chat, fpB)).toBe(false);
  });

  it('safety number format and symmetry', async () => {
    const a = randomBytes(32), b = randomBytes(32);
    const n = await safetyNumber(a, b);
    expect(n).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(await safetyNumber(b, a)).toBe(n);
    expect(await safetyNumber(a, randomBytes(32))).not.toBe(n);
  });

  it('LDK wrap/unwrap, wrong pass, tamper, downgrade guard', async () => {
    const ldk = randomBytes(32);
    const w = await wrapLdk('pässword ①', ldk, { iterations: 50 });
    expect(toHex(await unwrapLdk('pässword 1', w, { minIterations: 1 }))).toBe(toHex(ldk)); // NFKC normalised
    await typed(unwrapLdk('nope', w, { minIterations: 1 }), 'AUTH_FAILED');
    await typed(unwrapLdk('pässword 1', w), 'MALFORMED'); // default min = 600k
    await typed(unwrapLdk('pässword 1', w, { minIterations: 600_000 }), 'MALFORMED');
    const bad = w.slice(); bad[10]! ^= 1;
    await typed(unwrapLdk('pässword 1', bad, { minIterations: 1 }), 'AUTH_FAILED');
    await typed(unwrapLdk('x', w.subarray(1), { minIterations: 1 }), 'MALFORMED');
    await typed(wrapLdk('', ldk, { iterations: 5 }), 'MALFORMED');
  });

  it('ctEqual', () => {
    expect(ctEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(ctEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(ctEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
