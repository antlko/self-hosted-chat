import { type Bytes, ascii, concat, copy, ctEqual, expectLen, randomBytes, readU32, u32, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { PUB_LEN, SIG_LEN, sign, verify, verifySignedPrekey } from './identity';
import { PROTO_VERSION, TYPE_SKD } from './envelope';
import { GCM_TAG, aesGcmDecrypt, aesGcmEncrypt, hkdf } from './primitives';

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

const HDR_LEN = 2 + 16 + 16 + 16 + 4 + PUB_LEN; // 119
const PT_LEN = 16 + 4 + 4 + 32;
export const SKD_WIRE_LEN = HDR_LEN + 12 + PT_LEN + GCM_TAG + SIG_LEN;

export interface Ephemeral {
  privateKey: CryptoKey;
  publicRaw: Uint8Array;
}

export interface SkdContent {
  chatId: Bytes;
  senderDev: Bytes;
  skId: number;
  nStart: number;
  ck: Bytes;
}

async function ecdhBits(priv: CryptoKey, pubRaw: Uint8Array): Promise<Bytes> {
  const pub = await subtle().importKey('raw', copy(pubRaw), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: pub }, priv, 256));
}

async function skdKey(ss: Uint8Array, ePub: Uint8Array, spkPub: Uint8Array): Promise<Bytes> {
  return hkdf(ss, concat(ePub, spkPub), ascii('skd-v1'), 32);
}

/**
 * Seal a sender key for one recipient device. First verifies the recipient's
 * signed prekey signature under the recipient's trusted IK.
 * `ephemeral` and `nonce` are injectable for test vectors only.
 */
export async function sealSkd(args: {
  senderIdentityKey: CryptoKey;
  chatId: Uint8Array;
  senderDev: Uint8Array;
  recipientDev: Uint8Array;
  recipientIkPub: Uint8Array;
  recipientSpkId: number;
  recipientSpkPub: Uint8Array;
  recipientSpkSig: Uint8Array;
  skId: number;
  nStart: number;
  ck: Uint8Array;
  ephemeral?: Ephemeral;
  nonce?: Uint8Array;
}): Promise<Bytes> {
  return guard(async () => {
    expectLen(args.chatId, 16, 'chatId');
    expectLen(args.senderDev, 16, 'senderDev');
    expectLen(args.recipientDev, 16, 'recipientDev');
    expectLen(args.ck, 32, 'chain key');
    expectLen(args.recipientSpkPub, PUB_LEN, 'recipient SPK');
    if (!(await verifySignedPrekey(args.recipientIkPub, args.recipientDev, args.recipientSpkId, args.recipientSpkPub, args.recipientSpkSig))) {
      throw new CryptoError('AUTH_FAILED', 'recipient signed prekey signature invalid');
    }
    let eph = args.ephemeral;
    if (!eph) {
      const kp = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      eph = { privateKey: kp.privateKey, publicRaw: new Uint8Array(await subtle().exportKey('raw', kp.publicKey)) };
    }
    const nonce = args.nonce ?? randomBytes(12);
    expectLen(nonce, 12, 'nonce');
    const ePub = eph.publicRaw;
    const ss = await ecdhBits(eph.privateKey, args.recipientSpkPub);
    const k = await skdKey(ss, ePub, args.recipientSpkPub);
    const hdr = concat(new Uint8Array([PROTO_VERSION, TYPE_SKD]), args.chatId, args.senderDev, args.recipientDev, u32(args.recipientSpkId), ePub);
    const pt = concat(args.chatId, u32(args.skId), u32(args.nStart), args.ck);
    const ct = await aesGcmEncrypt(k, nonce, hdr, pt);
    wipe(ss, k, pt);
    const sig = await sign(args.senderIdentityKey, concat(hdr, nonce, ct));
    return concat(hdr, nonce, ct, sig);
  });
}

/** Verify sender signature under the sender's trusted IK, then decrypt. */
export async function openSkd(args: {
  recipientSpkPrivateKey: CryptoKey;
  recipientSpkPub: Uint8Array;
  recipientSpkId: number;
  recipientDev: Uint8Array;
  senderIkPub: Uint8Array;
  /** Chat this SKD must belong to (from the caller's context); mismatch is rejected. */
  expectedChatId: Uint8Array;
  /** Sender device whose trusted IK is `senderIkPub`; mismatch is rejected. */
  expectedSenderDev: Uint8Array;
  wire: Uint8Array;
}): Promise<SkdContent> {
  return guard(async () => {
    expectLen(args.recipientDev, 16, 'recipientDev');
    expectLen(args.recipientSpkPub, PUB_LEN, 'recipient SPK');
    expectLen(args.senderIkPub, PUB_LEN, 'sender identity key');
    expectLen(args.expectedChatId, 16, 'expectedChatId');
    expectLen(args.expectedSenderDev, 16, 'expectedSenderDev');
    const w = args.wire;
    if (!(w instanceof Uint8Array) || w.length !== SKD_WIRE_LEN) throw new CryptoError('MALFORMED', 'SKD length');
    if (w[0] !== PROTO_VERSION || w[1] !== TYPE_SKD) throw new CryptoError('UNSUPPORTED', 'SKD version/type');
    const hdr = w.subarray(0, HDR_LEN);
    const nonce = w.subarray(HDR_LEN, HDR_LEN + 12);
    const ct = w.subarray(HDR_LEN + 12, w.length - SIG_LEN);
    const sig = w.subarray(w.length - SIG_LEN);
    if (!(await verify(args.senderIkPub, concat(hdr, nonce, ct), sig))) throw new CryptoError('AUTH_FAILED');
    if (!ctEqual(hdr.subarray(2, 18), args.expectedChatId) || !ctEqual(hdr.subarray(18, 34), args.expectedSenderDev)) {
      throw new CryptoError('MALFORMED', 'SKD chatId/senderDev mismatch');
    }
    if (!ctEqual(hdr.subarray(34, 50), args.recipientDev) || readU32(hdr, 50) !== args.recipientSpkId) {
      throw new CryptoError('MALFORMED', 'SKD not addressed to this device/prekey');
    }
    const ePub = hdr.subarray(54);
    let ss: Bytes;
    try {
      ss = await ecdhBits(args.recipientSpkPrivateKey, ePub);
    } catch {
      throw new CryptoError('MALFORMED', 'bad ephemeral key');
    }
    const k = await skdKey(ss, ePub, args.recipientSpkPub);
    let pt: Bytes;
    try {
      pt = await aesGcmDecrypt(k, nonce, hdr, ct);
    } finally {
      wipe(ss, k);
    }
    if (!ctEqual(pt.subarray(0, 16), hdr.subarray(2, 18))) {
      wipe(pt);
      throw new CryptoError('AUTH_FAILED');
    }
    const out = { chatId: copy(hdr.subarray(2, 18)), senderDev: copy(hdr.subarray(18, 34)), skId: readU32(pt, 16), nStart: readU32(pt, 20), ck: copy(pt.subarray(24, 56)) };
    wipe(pt);
    return out;
  });
}
