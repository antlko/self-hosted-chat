// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { type Bytes, toHex } from './bytes';
import { CryptoError } from './errors';
import { fingerprint, verifySignedPrekey } from './identity';
import { pad } from './padding';
import { chainStep, msgKeyNonce, sha256 } from './primitives';
import { ReceiverChain, SenderChain } from './senderkey';
import { openMessage, sealMessage } from './envelope';
import { openSkd, sealSkd } from './skd';
import { CHUNK_CT_SIZE, decryptMedia, encryptMedia } from './media';
import { decodeInvite, encodeInvite, joinProof } from './invite';
import { safetyNumber, safetyQrPayload } from './safety';
import { unwrapLdk, wrapLdk } from './ldk';
import { importEcdhPrivate, importEcdsaPrivate } from './testing';
import { h, pattern, vectors as V } from './helpers.test-util';

const ctx = () => ({ chatId: h(V.message.chat_id_hex), senderDev: h(V.message.sender_dev_hex), clientMsgId: h(V.message.client_msg_id_hex) });

describe('Go-generated vectors (byte-for-byte)', () => {
  it('chain n=0..5', async () => {
    let ck: Bytes = h(V.chain.ck0_hex);
    for (const s of V.chain.steps) {
      expect(toHex(ck)).toBe(s.ck_hex);
      const { mk, next } = await chainStep(ck);
      expect(toHex(mk)).toBe(s.mk_hex);
      expect(toHex(next)).toBe(s.ck_next_hex);
      const { key, nonce } = await msgKeyNonce(mk);
      expect(toHex(key)).toBe(s.aes_key_hex);
      expect(toHex(nonce)).toBe(s.nonce_hex);
      ck = next;
    }
  });

  it('skip to n=2000 (key matches), 2001 rejected', async () => {
    const sk = V.chain.skip;
    const rc = ReceiverChain.create(V.message.sk_id, 0, h(V.chain.ck0_hex));
    const d = await rc.exclusive(() => rc.derive(2000, 0));
    expect(toHex(d.key)).toBe(sk.aes_key_2000_hex);
    expect(toHex(d.nonce)).toBe(sk.nonce_2000_hex);
    d.discard();
    await expect(rc.exclusive(() => rc.derive(2001, 0))).rejects.toMatchObject({ code: 'TOO_FAR_AHEAD' });
    // chain state untouched after discard
    expect(rc.next).toBe(0);
    expect(rc.skippedCount).toBe(0);
  });

  it('padding', () => {
    for (const p of V.padding) expect(toHex(pad(h(p.plain_hex)))).toBe(p.padded_hex);
  });

  it('message envelopes: deterministic part equal, Go signature verifies, plaintext recovered', async () => {
    const ikPriv = await importEcdsaPrivate(h(V.message.ik_priv_hex), h(V.message.ik_pub_hex));
    for (const c of V.message.cases) {
      // Go -> TS
      const rc = ReceiverChain.create(V.message.sk_id, 0, h(V.message.recv_ck0_hex));
      const open = openMessage({ senderIkPub: h(V.message.ik_pub_hex), context: ctx(), chain: rc, envelope: h(c.envelope_hex) });
      if (c.expect_ok) expect(toHex(await open)).toBe(c.plaintext_hex);
      else await expect(open).rejects.toMatchObject({ code: 'TOO_FAR_AHEAD' });
      // TS seal == Go seal modulo randomised signature
      const sc = SenderChain.fromState(V.message.sk_id, c.n, h(c.ck_hex));
      const env = await sealMessage({ identityKey: ikPriv, context: ctx(), chain: sc, plaintext: h(c.plaintext_hex) });
      expect(toHex(env.subarray(0, env.length - 64))).toBe(c.envelope_unsigned_hex);
    }
  });

  it('SKD with fixed ephemeral key and nonce; Go wire opens in TS', async () => {
    const s = V.skd;
    const ikPriv = await importEcdsaPrivate(h(s.sender_ik_priv_hex), h(s.sender_ik_pub_hex));
    const spkPriv = await importEcdhPrivate(h(s.spk_priv_hex), h(s.spk_pub_hex));
    const ephPriv = await importEcdhPrivate(h(s.eph_priv_hex), h(s.eph_pub_hex));
    const wire = await sealSkd({
      senderIdentityKey: ikPriv, chatId: h(s.chat_id_hex), senderDev: h(s.sender_dev_hex), recipientDev: h(s.recipient_dev_hex),
      recipientIkPub: h(s.sender_ik_pub_hex), recipientSpkId: s.spk_id, recipientSpkPub: h(s.spk_pub_hex), recipientSpkSig: h(V.spk.spk_sig_hex),
      skId: s.sk_id, nStart: s.n_start, ck: h(s.ck_hex), ephemeral: { privateKey: ephPriv, publicRaw: h(s.eph_pub_hex) }, nonce: h(s.nonce_hex),
    });
    expect(toHex(wire.subarray(0, wire.length - 64))).toBe(s.wire_unsigned_hex);
    const got = await openSkd({
      recipientSpkPrivateKey: spkPriv, recipientSpkPub: h(s.spk_pub_hex), recipientSpkId: s.spk_id, recipientDev: h(s.recipient_dev_hex),
      senderIkPub: h(s.sender_ik_pub_hex), expectedChatId: h(s.chat_id_hex), expectedSenderDev: h(s.sender_dev_hex), wire: h(s.wire_hex),
    });
    expect(toHex(got.ck)).toBe(s.ck_hex);
    expect(got.nStart).toBe(s.n_start);
    expect(got.skId).toBe(s.sk_id);
  });

  it('SPK signature made by Go verifies', async () => {
    const p = V.spk;
    expect(await verifySignedPrekey(h(p.ik_pub_hex), h(p.device_id_hex), p.key_id, h(p.spk_pub_hex), h(p.spk_sig_hex))).toBe(true);
    expect(await verifySignedPrekey(h(p.ik_pub_hex), h(p.device_id_hex), p.key_id + 1, h(p.spk_pub_hex), h(p.spk_sig_hex))).toBe(false);
  });

  it('media chunks incl. final chunk', async () => {
    const m = V.media;
    for (const c of m.cases) {
      const ct = await encryptMedia(h(m.key_hex), h(m.nonce_prefix_hex), pattern(c.plain_len));
      expect(ct.length).toBe(c.ct_len);
      expect(toHex(await sha256(ct))).toBe(c.ct_sha256_hex);
      const hashes: string[] = [];
      for (let o = 0; o < ct.length; o += CHUNK_CT_SIZE) hashes.push(toHex(await sha256(ct.subarray(o, o + CHUNK_CT_SIZE))));
      expect(hashes).toEqual(c.chunk_sha256_hex);
      if (c.ct_hex) expect(toHex(await decryptMedia(h(m.key_hex), h(m.nonce_prefix_hex), h(c.ct_hex)))).toBe(toHex(pattern(c.plain_len)));
    }
  });

  it('fingerprint, safety number, invite, proof', async () => {
    const f = V.fingerprint;
    expect(toHex(await fingerprint(h(f.ik_pub_hex)))).toBe(f.fp_hex);
    expect(toHex(await fingerprint(h(f.ik_pub_b_hex)))).toBe(f.fp_b_hex);
    const s = V.safety_number;
    expect(await safetyNumber(h(s.fp_a_hex), h(s.fp_b_hex))).toBe(s.digits);
    expect(await safetyNumber(h(s.fp_b_hex), h(s.fp_a_hex))).toBe(s.digits);
    expect(await safetyQrPayload(h(s.fp_a_hex), h(s.fp_b_hex))).toBe(s.qr);
    expect(s.digits.split(' ')).toHaveLength(12);
    const i = V.invite;
    expect(encodeInvite({ inviteId: h(i.invite_id_hex), secret: h(i.secret_hex), fpPrefix: h(i.fp_prefix_hex) })).toBe(i.code);
    expect(toHex(decodeInvite(i.code).secret)).toBe(i.secret_hex);
    const p = V.proof;
    expect(toHex(await joinProof(h(p.secret_hex), h(p.invite_id_hex), h(p.chat_id_hex), h(p.fp_invitee_hex)))).toBe(p.proof_hex);
  });

  it('LDK wrap is byte-identical and unwraps', async () => {
    const l = V.ldk;
    const w = await wrapLdk(l.passphrase, h(l.ldk_hex), { iterations: l.iterations, salt: h(l.salt_hex), nonce: h(l.nonce_hex) });
    expect(toHex(w)).toBe(l.wrapped_hex);
    expect(toHex(await unwrapLdk(l.passphrase, w, { minIterations: 1 }))).toBe(l.ldk_hex);
    await expect(unwrapLdk('wrong', w, { minIterations: 1 })).rejects.toBeInstanceOf(CryptoError);
  });
});
