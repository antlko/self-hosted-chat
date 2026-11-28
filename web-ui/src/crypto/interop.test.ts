// @vitest-environment node
//
// TS -> Go interop. This test builds fresh TS-produced artefacts (envelopes, SKD,
// media, wrapped LDK, join proof), checks they open in TS, and when WRITE_FIXTURES=1
// writes them to backend/internal/e2eref/testdata/ts-fixtures.json. The Go test
// TestInteropTSFixtures reads that committed file and opens everything with the
// independent Go implementation. Go -> TS direction is covered by vectors.test.ts
// (docs/PROTOCOL-vectors.json holds Go-sealed envelopes/SKD/media/LDK).
import { expect, it } from 'vitest';
import { randomBytes, toHex } from './bytes';
import { sealMessage } from './envelope';
import { createSignedPrekey, fingerprint, generateIdentity } from './identity';
import { joinProof } from './invite';
import { unwrapLdk, wrapLdk } from './ldk';
import { decryptMedia, encryptMedia } from './media';
import { sha256 } from './primitives';
import { SenderChain } from './senderkey';
import { openSkd, sealSkd } from './skd';
import { exportScalar } from './testing';

it('produces fixtures that TS itself can open (and writes them for Go when WRITE_FIXTURES=1)', async () => {
  const ik = await generateIdentity();
  const ctx = { chatId: randomBytes(16), senderDev: randomBytes(16), clientMsgId: randomBytes(16) };
  const recvDev = randomBytes(16);
  const spk = await createSignedPrekey(ik, recvDev, 11, true);
  const skId = 0xdeadbeef;
  const ck0 = randomBytes(32);

  const chain = SenderChain.fromState(skId, 0, ck0);
  const envelopes = [];
  const texts = ['', 'hello from TS', 'Привіт 世界 🌍', 'x'.repeat(300)];
  for (const [n, t] of texts.entries()) {
    const plaintext = new TextEncoder().encode(t);
    envelopes.push({ n, plaintext: toHex(plaintext), envelope: toHex(await sealMessage({ identityKey: ik.privateKey, context: ctx, chain, plaintext })) });
  }

  const skdCk = randomBytes(32);
  const wire = await sealSkd({
    senderIdentityKey: ik.privateKey, chatId: ctx.chatId, senderDev: ctx.senderDev, recipientDev: recvDev, recipientIkPub: ik.publicRaw,
    recipientSpkId: 11, recipientSpkPub: spk.publicRaw, recipientSpkSig: spk.signature, skId: 77, nStart: 5, ck: skdCk,
  });
  const opened = await openSkd({ recipientSpkPrivateKey: spk.privateKey, recipientSpkPub: spk.publicRaw, recipientSpkId: 11, recipientDev: recvDev, senderIkPub: ik.publicRaw, expectedChatId: ctx.chatId, expectedSenderDev: ctx.senderDev, wire });
  expect(toHex(opened.ck)).toBe(toHex(skdCk));

  const mKey = randomBytes(32), mPrefix = randomBytes(8);
  const mPlain = randomBytes(70_000);
  const mCt = await encryptMedia(mKey, mPrefix, mPlain);
  expect(toHex(await decryptMedia(mKey, mPrefix, mCt))).toBe(toHex(mPlain));

  const ldk = randomBytes(32);
  const wrapped = await wrapLdk('interop passphrase', ldk, { iterations: 1000 });
  expect(toHex(await unwrapLdk('interop passphrase', wrapped, { minIterations: 1 }))).toBe(toHex(ldk));

  const secret = randomBytes(16), inviteId = randomBytes(16), fp = await fingerprint(ik.publicRaw);
  const proof = await joinProof(secret, inviteId, ctx.chatId, fp);

  const fixtures = {
    ikPub: toHex(ik.publicRaw), chatId: toHex(ctx.chatId), senderDev: toHex(ctx.senderDev), recipientDev: toHex(recvDev), clientMsgId: toHex(ctx.clientMsgId),
    spkPriv: toHex(await exportScalar(spk.privateKey)), spkId: 11, skId, ck0: toHex(ck0), envelopes,
    skd: { wire: toHex(wire), ck: toHex(skdCk), skId: 77, nStart: 5 },
    media: { key: toHex(mKey), noncePrefix: toHex(mPrefix), plainSha256: toHex(await sha256(mPlain)), plainLen: mPlain.length, ct: toHex(mCt) },
    ldk: { pass: 'interop passphrase', ldk: toHex(ldk), wrapped: toHex(wrapped) },
    proof: { secret: toHex(secret), inviteId: toHex(inviteId), chatId: toHex(ctx.chatId), fp: toHex(fp), proof: toHex(proof) },
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proc = (globalThis as any).process;
  if (proc?.env?.WRITE_FIXTURES === '1') {
    const fsName = 'node:fs';
    const fs = await import(/* @vite-ignore */ fsName);
    fs.writeFileSync(new URL('../../../backend/internal/e2eref/testdata/ts-fixtures.json', import.meta.url), JSON.stringify(fixtures, null, 1) + '\n');
  }
});
