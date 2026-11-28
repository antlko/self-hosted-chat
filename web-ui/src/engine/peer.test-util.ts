/** Test helper: a fabricated remote member (identity, sender chain) injected straight into an engine's state. */
import { ReceiverChain, SenderChain, generateIdentity, sealMessage, createSignedPrekey, fingerprint } from '../crypto';
import { put, type ContactRecord, type MemberRecord, type TrustLevel } from '../store/types';
import type { Engine } from './engine';
import { encodeBody, type MessageBody } from './body';
import { b64, hex, newUuid, uuidToBytes } from './util';

export async function addPeer(e: Engine, chatId: string, opts: { trust?: TrustLevel; joinedSeq?: number; chatTrusted?: boolean } = {}) {
  const ctx = e.internals.ctx;
  const identity = await generateIdentity(false);
  const deviceId = newUuid();
  const userId = newUuid();
  const spk = await createSignedPrekey(identity, uuidToBytes(deviceId), 1, false);
  const member: MemberRecord = { chatId, userId, deviceId, identityPub: identity.publicRaw, role: 'member', joinedSeq: opts.joinedSeq ?? 0, deliveredSeq: 0, readSeq: 0, left: false };
  const contact: ContactRecord = { userId, deviceId, identityPub: identity.publicRaw, trust: opts.trust ?? 'verified', firstSeenAt: 0 };
  await ctx.apply([put('members', member), put('contacts', contact)]);
  ctx.members.get(chatId)!.set(userId, member);
  ctx.contacts.set(userId, contact);
  if (opts.chatTrusted !== false) {
    // under the chat lock: concurrent engine writes (acks, previews) must not overwrite the trusted set
    await ctx.locks.run(chatId, async () => {
      const chat = ctx.chats.get(chatId)!;
      if (!chat.trustedUsers) return;
      const next = { ...chat, trustedUsers: [...chat.trustedUsers, userId] };
      await ctx.apply([put('chats', next)]);
      ctx.chats.set(chatId, next);
    });
  }
  const sender = SenderChain.create();
  const snap = sender.snapshot();
  const bundle = { deviceId, userId, identityPub: b64(identity.publicRaw), spk: { keyId: 1, pub: b64(spk.publicRaw), sig: b64(spk.signature) } };
  return {
    userId,
    deviceId,
    identity,
    bundle,
    fpHex: hex(await fingerprint(identity.publicRaw)),
    skId: snap.skId,
    async installChain(): Promise<void> {
      const chain = ReceiverChain.create(snap.skId, snap.n, snap.ck);
      await ctx.apply([await ctx.keys.recvOp(chatId, deviceId, snap.skId, chain.serialize(), Date.now())]);
    },
    async seal(body: MessageBody | string, seq: number) {
      const clientMsgId = newUuid();
      const b: MessageBody = typeof body === 'string' ? { v: 1, t: 'text', text: body } : body;
      const envelope = await sealMessage({ identityKey: identity.privateKey, context: { chatId: uuidToBytes(chatId), senderDev: uuidToBytes(deviceId), clientMsgId: uuidToBytes(clientMsgId) }, chain: sender, plaintext: encodeBody(b) });
      return { seq, from: deviceId, clientMsgId, envelope: b64(envelope), ts: Date.now() };
    },
  };
}
