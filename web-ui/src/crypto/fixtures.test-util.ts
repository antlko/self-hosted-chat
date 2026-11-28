// Shared setup for property/edge tests (not a test file itself).
import { type Bytes, randomBytes } from './bytes';
import { type MessageContext, openMessage, sealMessage } from './envelope';
import { type Identity, generateIdentity } from './identity';
import { ReceiverChain, SenderChain } from './senderkey';

export interface Pair {
  id: Identity;
  ctx: MessageContext;
  sender: SenderChain;
  receiver: ReceiverChain;
}

export async function makePair(): Promise<Pair> {
  const id = await generateIdentity();
  const sender = SenderChain.create();
  const snap = sender.snapshot();
  return {
    id,
    ctx: { chatId: randomBytes(16), senderDev: randomBytes(16), clientMsgId: randomBytes(16) },
    sender,
    receiver: ReceiverChain.create(snap.skId, snap.n, snap.ck),
  };
}

export const seal = (p: Pair, plaintext: Uint8Array, ctx: MessageContext = p.ctx): Promise<Bytes> =>
  sealMessage({ identityKey: p.id.privateKey, context: ctx, chain: p.sender, plaintext });

export const open = (p: Pair, envelope: Uint8Array, ctx: MessageContext = p.ctx, pub: Uint8Array = p.id.publicRaw): Promise<Bytes> =>
  openMessage({ senderIkPub: pub, context: ctx, chain: p.receiver, envelope });
