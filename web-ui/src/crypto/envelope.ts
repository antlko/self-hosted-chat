import { type Bytes, ascii, concat, expectLen, readU32, u32, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { sign, verify, PUB_LEN, SIG_LEN } from './identity';
import { MAX_PLAINTEXT, PAD_BLOCK, pad, unpad } from './padding';
import { GCM_TAG, aesGcmDecrypt, aesGcmEncrypt } from './primitives';
import { type ReceiverChain, type SenderChain } from './senderkey';

export const PROTO_VERSION = 1;
export const TYPE_MSG = 1;
export const TYPE_SKD = 2;
const HEADER_LEN = 10;
const MIN_CT = PAD_BLOCK + GCM_TAG;
const MAX_CT = MAX_PLAINTEXT + PAD_BLOCK + GCM_TAG;

export interface MessageContext {
  chatId: Uint8Array; // 16 bytes
  senderDev: Uint8Array; // 16 bytes
  clientMsgId: Uint8Array; // 16 bytes
}

function checkCtx(c: MessageContext): void {
  expectLen(c?.chatId, 16, 'chatId');
  expectLen(c.senderDev, 16, 'senderDev');
  expectLen(c.clientMsgId, 16, 'clientMsgId');
}

/** AAD = "msg-v1"||chatId||senderDev||clientMsgId||v||type||skId||n */
export function messageAad(c: MessageContext, skId: number, n: number): Bytes {
  return concat(ascii('msg-v1'), c.chatId, c.senderDev, c.clientMsgId, new Uint8Array([PROTO_VERSION, TYPE_MSG]), u32(skId), u32(n));
}

/** Seal a plaintext into an envelope; advances (and wipes) the sender chain. */
export async function sealMessage(args: {
  identityKey: CryptoKey;
  context: MessageContext;
  chain: SenderChain;
  plaintext: Uint8Array;
}): Promise<Bytes> {
  return guard(async () => {
    checkCtx(args.context);
    if (!(args.plaintext instanceof Uint8Array)) throw new CryptoError('MALFORMED', 'plaintext');
    const padded = pad(args.plaintext);
    const { n, key, nonce } = await args.chain.advance();
    try {
      const aad = messageAad(args.context, args.chain.skId, n);
      const ct = await aesGcmEncrypt(key, nonce, aad, padded);
      const sig = await sign(args.identityKey, concat(aad, ct));
      return concat(new Uint8Array([PROTO_VERSION, TYPE_MSG]), u32(args.chain.skId), u32(n), ct, sig);
    } finally {
      wipe(key, nonce, padded);
    }
  });
}

/** Parse skId and n so the caller can pick the right ReceiverChain. */
export function parseEnvelopeHeader(env: Uint8Array): { skId: number; n: number } {
  if (!(env instanceof Uint8Array) || env.length < HEADER_LEN + MIN_CT + SIG_LEN || env.length > HEADER_LEN + MAX_CT + SIG_LEN) {
    throw new CryptoError('MALFORMED', 'envelope length');
  }
  if (env[0] !== PROTO_VERSION || env[1] !== TYPE_MSG) throw new CryptoError('UNSUPPORTED', 'envelope version/type');
  return { skId: readU32(env, 2), n: readU32(env, 6) };
}

/**
 * Verify signature, decrypt and un-pad. Chain state changes only on full success.
 * Throws CryptoError (AUTH_FAILED, REPLAY, TOO_FAR_AHEAD, SENDER_KEY_MISMATCH, MALFORMED, UNSUPPORTED).
 */
export async function openMessage(args: {
  senderIkPub: Uint8Array;
  context: MessageContext;
  chain: ReceiverChain;
  envelope: Uint8Array;
  nowMs?: number;
}): Promise<Bytes> {
  return guard(async () => {
    checkCtx(args.context);
    expectLen(args.senderIkPub, PUB_LEN, 'sender identity key');
    const env = args.envelope;
    const { skId, n } = parseEnvelopeHeader(env);
    const ct = env.subarray(HEADER_LEN, env.length - SIG_LEN);
    const sig = env.subarray(env.length - SIG_LEN);
    if ((ct.length - GCM_TAG) % PAD_BLOCK !== 0) throw new CryptoError('MALFORMED', 'ciphertext length');
    if (skId !== args.chain.skId) throw new CryptoError('SENDER_KEY_MISMATCH');
    const aad = messageAad(args.context, skId, n);
    if (!(await verify(args.senderIkPub, concat(aad, ct), sig))) throw new CryptoError('AUTH_FAILED');
    return args.chain.exclusive(async () => {
      const d = await args.chain.derive(n, args.nowMs ?? Date.now());
      let padded: Bytes | undefined;
      try {
        padded = await aesGcmDecrypt(d.key, d.nonce, aad, ct);
        const pt = unpadOrAuthFail(padded);
        d.commit();
        return pt;
      } catch (e) {
        d.discard();
        throw e;
      } finally {
        wipe(d.key, d.nonce, padded);
      }
    });
  });
}

function unpadOrAuthFail(p: Uint8Array): Bytes {
  try {
    return unpad(p);
  } catch {
    throw new CryptoError('AUTH_FAILED');
  }
}
