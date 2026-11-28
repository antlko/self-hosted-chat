import { type Bytes, ascii, concat, ctEqual, expectLen, fromBase64Url, toBase64Url } from './bytes';
import { CryptoError, guard } from './errors';
import { fingerprint } from './identity';
import { hmac } from './primitives';

export interface Invite {
  inviteId: Bytes;
  secret: Bytes;
  fpPrefix: Bytes;
}

export function encodeInvite(inv: { inviteId: Uint8Array; secret: Uint8Array; fpPrefix: Uint8Array }): string {
  expectLen(inv.inviteId, 16, 'inviteId');
  expectLen(inv.secret, 16, 'secret');
  expectLen(inv.fpPrefix, 16, 'fpPrefix');
  return toBase64Url(concat(inv.inviteId, inv.secret, inv.fpPrefix));
}

export function decodeInvite(code: string): Invite {
  if (typeof code !== 'string' || code.length !== 64) throw new CryptoError('MALFORMED', 'invite code length');
  const b = fromBase64Url(code);
  if (b.length !== 48) throw new CryptoError('MALFORMED', 'invite code length');
  return { inviteId: b.slice(0, 16), secret: b.slice(16, 32), fpPrefix: b.slice(32, 48) };
}

/** True iff the inviter's identity key matches the fingerprint prefix in the invite (mismatch = hard stop). */
export async function inviteMatchesIdentity(inv: Invite, inviterIkPub: Uint8Array): Promise<boolean> {
  const fp = await fingerprint(inviterIkPub);
  return ctEqual(fp.subarray(0, 16), inv.fpPrefix);
}

/** proof = HMAC(secret, "join-v1"||inviteId||chatId||fp_invitee) */
export async function joinProof(secret: Uint8Array, inviteId: Uint8Array, chatId: Uint8Array, fpInvitee: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    expectLen(secret, 16, 'secret');
    expectLen(inviteId, 16, 'inviteId');
    expectLen(chatId, 16, 'chatId');
    expectLen(fpInvitee, 32, 'fpInvitee');
    return hmac(secret, concat(ascii('join-v1'), inviteId, chatId, fpInvitee));
  });
}

export async function verifyJoinProof(proof: Uint8Array, secret: Uint8Array, inviteId: Uint8Array, chatId: Uint8Array, fpInvitee: Uint8Array): Promise<boolean> {
  try {
    return ctEqual(proof, await joinProof(secret, inviteId, chatId, fpInvitee));
  } catch {
    return false;
  }
}
