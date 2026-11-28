// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ReceiverChain, SenderChain, generateIdentity, randomBytes, sealMessage } from '../crypto';
import { type DecryptJob, runDecryptJob } from './decrypt';

describe('decrypt backend is Worker-shaped', () => {
  it('job and result survive structuredClone and decrypt in order; failures do not advance the chain', async () => {
    const ik = await generateIdentity(false);
    const chatId = randomBytes(16);
    const dev = randomBytes(16);
    const sender = SenderChain.create();
    const snap = sender.snapshot();
    const chain = ReceiverChain.create(snap.skId, snap.n, snap.ck);
    const items = [];
    for (let i = 0; i < 3; i++) {
      const clientMsgId = randomBytes(16);
      const envelope = await sealMessage({ identityKey: ik.privateKey, context: { chatId, senderDev: dev, clientMsgId }, chain: sender, plaintext: new TextEncoder().encode(`m${i}`) });
      items.push({ seq: 10 + i, clientMsgId, envelope });
    }
    const bad = { ...items[1]!, seq: 99, envelope: items[1]!.envelope.slice() };
    bad.envelope[20] ^= 1; // tampered ciphertext
    const job: DecryptJob = { chatId, groups: [{ senderDev: dev, senderIk: ik.publicRaw, chainState: chain.serialize(), items: [items[2]!, bad, items[0]!, items[1]!] }], nowMs: Date.now() };
    const cloned = structuredClone(job); // what postMessage would do
    const out = structuredClone(await runDecryptJob(cloned));
    const g = out.groups[0]!;
    expect(g.outcomes.map((o) => [o.seq, o.ok])).toEqual([
      [10, true],
      [11, true],
      [12, true],
      [99, false],
    ]);
    expect(g.outcomes.filter((o) => o.ok).map((o) => new TextDecoder().decode((o as { plaintext: Uint8Array }).plaintext))).toEqual(['m0', 'm1', 'm2']);
    expect(g.outcomes[3]).toMatchObject({ ok: false, code: 'AUTH_FAILED' });
    expect(ReceiverChain.deserialize(g.chainState).next).toBe(3);
    // replaying the same job against the updated chain state: every counter is consumed
    const again = await runDecryptJob({ ...job, groups: [{ ...job.groups[0]!, chainState: g.chainState }] });
    expect(again.groups[0]!.outcomes.filter((o) => !o.ok).map((o) => (o as { code: string }).code).sort()).toEqual(['AUTH_FAILED', 'REPLAY', 'REPLAY', 'REPLAY']);
  });
});
