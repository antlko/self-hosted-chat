/**
 * Call signalling seal (S7). Every ephemeral `call` relay blob is AES-256-GCM sealed under a key derived from the random
 * callKey (which travels inside the stored E2EE chat message that rings the callee) and signed by the sender's identity key,
 * so the SDP (with its DTLS fingerprint) is authenticated even though the server relays it.
 *
 * blob = ver(2) || seq(u32 BE) || ct+tag || sig(64)
 *   key   = HKDF(callKey, salt = "call-v2", info = callId)
 *   nonce = SHA-256("call-nonce-v2" || senderDeviceId)[0..4] || seq(u32) || dir(1) 0 0 0   (unique per (call, sender device, direction, seq))
 *   AAD   = "call-v2" || callIdLen(1) || callId || senderDevLen(1) || senderDeviceId || dir(1) || seq(u32)
 *   sig   = ECDSA-P256(IK_sender, "call-sig-v2" || AAD || ct+tag)
 * Direction 0 = caller to callee, 1 = callee to caller; it is implied by the role, never sent, so a reflected frame fails.
 * seq starts at 1 per direction and must strictly increase on receive (replay, duplicate and reordered frames are rejected).
 */
import { type Bytes, ascii, concat, copy, readU32, u32 } from './bytes';
import { CryptoError } from './errors';
import { aesGcmDecrypt, aesGcmEncrypt, hkdf, sha256 } from './primitives';
import { SIG_LEN, verify } from './identity';

export const CALL_VER = 2;
export const CALL_KEY_LEN = 32;
export const MAX_CALL_ID = 64;
const MAX_BLOB = 32 * 1024;
const LABEL = ascii('call-v2');
const SIG_LABEL = ascii('call-sig-v2');
const NONCE_LABEL = ascii('call-nonce-v2');

export type CallRole = 'caller' | 'callee';

export interface CallChannelInit {
  callId: string;
  callKey: Uint8Array;
  role: CallRole;
  /** Signs with our identity key. */
  sign: (data: Uint8Array) => Promise<Uint8Array>;
  /** Our device id and the peer's trusted device id (the device whose identity key signs): bound into nonce and AAD. */
  selfDeviceId: string;
  peerDeviceId: string;
  /** The peer's trusted identity public key (65 B raw P-256). */
  peerIdentityPub: Uint8Array;
}

/** Fresh random call id (url-safe, 22 chars) and key. */
export function newCallIds(): { callId: string; callKey: Bytes } {
  const id = globalThis.crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (const b of id) s += String.fromCharCode(b);
  const callId = btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { callId, callKey: globalThis.crypto.getRandomValues(new Uint8Array(CALL_KEY_LEN)) };
}

export class CallChannel {
  private key: Bytes | null = null;
  private readonly id: Bytes;
  private sendSeq = 0;
  private recvSeq = 0;
  private readonly outDir: 0 | 1;
  private readonly inDir: 0 | 1;
  private readonly init: CallChannelInit;
  private readonly selfDev: Bytes;
  private readonly peerDev: Bytes;
  private outPrefix: Bytes | null = null;
  private inPrefix: Bytes | null = null;

  constructor(init: CallChannelInit) {
    if (init.callKey.length !== CALL_KEY_LEN) throw new CryptoError('MALFORMED', 'callKey length');
    const id = ascii(init.callId);
    if (id.length === 0 || id.length > MAX_CALL_ID) throw new CryptoError('MALFORMED', 'callId length');
    this.init = { ...init, callKey: copy(init.callKey), peerIdentityPub: copy(init.peerIdentityPub) };
    this.id = id;
    this.selfDev = ascii(init.selfDeviceId);
    this.peerDev = ascii(init.peerDeviceId);
    if (!this.selfDev.length || this.selfDev.length > 64 || !this.peerDev.length || this.peerDev.length > 64) throw new CryptoError('MALFORMED', 'deviceId length');
    this.outDir = init.role === 'caller' ? 0 : 1;
    this.inDir = init.role === 'caller' ? 1 : 0;
  }

  private async derive(): Promise<Bytes> {
    this.key ??= await hkdf(this.init.callKey, LABEL, this.id, 32);
    return this.key;
  }

  private aad(dir: number, seq: number): Bytes {
    const dev = dir === this.outDir ? this.selfDev : this.peerDev;
    return concat(LABEL, new Uint8Array([this.id.length]), this.id, new Uint8Array([dev.length]), dev, new Uint8Array([dir]), u32(seq));
  }

  private async nonce(dir: number, seq: number): Promise<Bytes> {
    const mine = dir === this.outDir;
    let prefix = mine ? this.outPrefix : this.inPrefix;
    if (!prefix) {
      prefix = (await sha256(NONCE_LABEL, mine ? this.selfDev : this.peerDev)).slice(0, 4);
      if (mine) this.outPrefix = prefix;
      else this.inPrefix = prefix;
    }
    const n = new Uint8Array(12);
    n.set(prefix, 0);
    new DataView(n.buffer).setUint32(4, seq, false);
    n[8] = dir;
    return n;
  }

  /** Seals and signs one payload. The sequence number is consumed even if the caller drops the blob (gaps are fine). */
  async seal(plain: Uint8Array): Promise<Bytes> {
    const seq = ++this.sendSeq;
    if (seq > 0xfffffff0) throw new CryptoError('REPLAY', 'sequence exhausted');
    const ct = await aesGcmEncrypt(await this.derive(), await this.nonce(this.outDir, seq), this.aad(this.outDir, seq), plain);
    const sig = await this.init.sign(concat(SIG_LABEL, this.aad(this.outDir, seq), ct));
    if (sig.length !== SIG_LEN) throw new CryptoError('INTERNAL');
    const blob = concat(new Uint8Array([CALL_VER]), u32(seq), ct, sig);
    if (blob.length > MAX_BLOB) throw new CryptoError('MALFORMED', 'blob too large');
    return blob;
  }

  /**
   * Verifies the peer's signature, the sequence number and the AEAD tag (in that order) and returns the plaintext.
   * Throws CryptoError (MALFORMED | UNSUPPORTED | REPLAY | AUTH_FAILED); the receive counter advances only on success.
   */
  async open(blob: Uint8Array): Promise<Bytes> {
    if (blob.length < 1 + 4 + 16 + SIG_LEN || blob.length > MAX_BLOB) throw new CryptoError('MALFORMED');
    if (blob[0] !== CALL_VER) throw new CryptoError('UNSUPPORTED');
    const seq = readU32(blob, 1);
    if (seq <= this.recvSeq) throw new CryptoError('REPLAY');
    const ct = blob.subarray(5, blob.length - SIG_LEN);
    const sig = blob.subarray(blob.length - SIG_LEN);
    const aad = this.aad(this.inDir, seq);
    if (!(await verify(this.init.peerIdentityPub, concat(SIG_LABEL, aad, ct), sig))) throw new CryptoError('AUTH_FAILED');
    const pt = await aesGcmDecrypt(await this.derive(), await this.nonce(this.inDir, seq), aad, ct);
    // another frame may have been accepted while we awaited: keep strict monotonicity
    if (seq <= this.recvSeq) throw new CryptoError('REPLAY');
    this.recvSeq = seq;
    return pt;
  }
}
