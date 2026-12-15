// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SKIP, ReceiverChain, SenderChain, generateIdentity, randomBytes, sealMessage } from '../crypto';
import { type DecryptBackend, type DecryptJob, type DecryptResult, inlineDecryptBackend } from './decrypt';
import { FakeWorker } from './fake-worker.test-util';
import { createWorkerDecryptBackend } from './worker-backend';
import { SliceYielder, yieldToEventLoop } from './yield';

interface Fixture {
  job: DecryptJob;
  texts: string[];
}
async function fixture(opts: { count?: number; badSig?: boolean; far?: boolean } = {}): Promise<Fixture> {
  const ik = await generateIdentity(false);
  const other = await generateIdentity(false);
  const chatId = randomBytes(16);
  const dev = randomBytes(16);
  const sender = SenderChain.create();
  const snap = sender.snapshot();
  const chain = ReceiverChain.create(snap.skId, snap.n, snap.ck);
  const items: { seq: number; clientMsgId: Uint8Array; envelope: Uint8Array }[] = [];
  const texts: string[] = [];
  const seal = async (i: number, key = ik.privateKey) => {
    const clientMsgId = randomBytes(16);
    const envelope = await sealMessage({ identityKey: key, context: { chatId, senderDev: dev, clientMsgId }, chain: sender, plaintext: new TextEncoder().encode(`m${i}`) });
    return { seq: 100 + i, clientMsgId, envelope };
  };
  const count = opts.count ?? 12;
  for (let i = 0; i < count; i++) {
    texts.push(`m${i}`);
    items.push(await seal(i));
  }
  if (opts.badSig) items.push({ ...(await seal(count, other.privateKey)), seq: 900 }); // signed by a different identity
  if (opts.far) {
    for (let i = 0; i < MAX_SKIP + 5; i++) await seal(1000 + i);
    items.push({ ...(await seal(5000)), seq: 901 });
  }
  const shuffled = [...items].reverse(); // arrival order must not matter
  return { job: { chatId, groups: [{ senderDev: dev, senderIk: ik.publicRaw, chainState: chain.serialize(), items: shuffled }], nowMs: Date.now() }, texts };
}

const strip = (r: DecryptResult) => JSON.parse(JSON.stringify(r, (_k, v) => (v instanceof Uint8Array ? Array.from(v) : v)));

describe('worker backend equals the inline backend', () => {
  it('plaintexts, updated chain state and failure codes are identical across the message boundary', async () => {
    const { job } = await fixture({ badSig: true, far: true });
    const be = createWorkerDecryptBackend({ create: () => new FakeWorker('ok'), minItems: 0 });
    const viaWorker = await be.decryptBatch(job);
    const inline = await inlineDecryptBackend.decryptBatch(job);
    expect(strip(viaWorker)).toEqual(strip(inline));
    const o = viaWorker.groups[0]!.outcomes;
    expect(o.filter((x) => x.ok)).toHaveLength(12);
    expect(o.find((x) => x.seq === 900)).toMatchObject({ ok: false });
    expect(o.find((x) => x.seq === 901)).toEqual({ seq: 901, ok: false, code: 'TOO_FAR_AHEAD' });
    be.terminate();
  }, 60_000);

  it('replayed counters give the same REPLAY codes and the same state through both backends', async () => {
    const { job } = await fixture({ count: 10 });
    const be = createWorkerDecryptBackend({ create: () => new FakeWorker('ok'), minItems: 0 });
    const first = await be.decryptBatch(job);
    const again = { ...job, groups: [{ ...job.groups[0]!, chainState: first.groups[0]!.chainState }] };
    const a = await be.decryptBatch(again);
    const b = await inlineDecryptBackend.decryptBatch(again);
    expect(strip(a)).toEqual(strip(b));
    expect(a.groups[0]!.outcomes.every((x) => !x.ok && x.code === 'REPLAY')).toBe(true);
    be.terminate();
  });

  it('the caller job is not mutated and the worker side holds no secrets after the job', async () => {
    const { job } = await fixture({ count: 9 });
    const before = structuredClone(job);
    let w!: FakeWorker;
    const be = createWorkerDecryptBackend({ create: () => (w = new FakeWorker('ok')), minItems: 0 });
    await be.decryptBatch(job);
    expect(job).toEqual(before);
    // the worker's own copy of the request was zeroed by handleDecryptRequest
    expect(w.seen[0]!.job.groups[0]!.chainState.every((b) => b === 0)).toBe(true);
    be.terminate();
  });

  it('small jobs stay inline and never start a worker', async () => {
    const { job } = await fixture({ count: 3 });
    const create = vi.fn(() => new FakeWorker('ok'));
    const be = createWorkerDecryptBackend({ create });
    await be.decryptBatch(job);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('fallback', () => {
  afterEach(() => vi.useRealTimers());

  const consumedOnce = async (be: DecryptBackend, job: DecryptJob) => {
    const out = await be.decryptBatch(job);
    const g = out.groups[0]!;
    expect(g.outcomes.filter((o) => o.ok)).toHaveLength(12);
    expect(ReceiverChain.deserialize(g.chainState).next).toBe(12); // consumed exactly once, not twice
  };

  for (const mode of ['error', 'garbage', 'throw-create'] as const) {
    it(`${mode}: the same job is re-run inline, chain consumed once, worker stays off`, async () => {
      const { job } = await fixture();
      const reasons: string[] = [];
      let created = 0;
      let t = 0;
      const be = createWorkerDecryptBackend({
        create: () => {
          created++;
          if (mode === 'throw-create') throw new Error('no workers');
          return new FakeWorker(mode);
        },
        minItems: 0,
        now: () => t,
        onFallback: (r) => reasons.push(r),
      });
      await consumedOnce(be, job);
      expect(reasons).toHaveLength(1);
      expect(be.mode).toBe('off');
      await consumedOnce(be, job); // next job: inline straight away, no new worker
      expect(created).toBe(1);
      t = 6 * 60_000; // cooldown over: tried again
      await consumedOnce(be, job);
      expect(created).toBe(2);
      be.terminate();
    });
  }

  it('timeout: worker terminated, late result dropped, inline result used', async () => {
    vi.useFakeTimers();
    const { job } = await fixture();
    let w!: FakeWorker;
    const reasons: string[] = [];
    const be = createWorkerDecryptBackend({ create: () => (w = new FakeWorker('silent')), minItems: 0, timeoutMs: () => 1000, onFallback: (r) => reasons.push(r) });
    const p = be.decryptBatch(job);
    await vi.advanceTimersByTimeAsync(1001);
    const out = await p;
    expect(reasons).toEqual(['timeout']);
    expect(w.terminated).toBe(true);
    expect(ReceiverChain.deserialize(out.groups[0]!.chainState).next).toBe(12);
    expect(out.groups[0]!.outcomes.filter((o) => o.ok)).toHaveLength(12);
  });

  it('terminate() mid-flight resolves the job inline and does not disable the worker', async () => {
    const { job } = await fixture();
    const create = vi.fn(() => new FakeWorker('silent'));
    const be = createWorkerDecryptBackend({ create, minItems: 0 });
    const p = be.decryptBatch(job);
    be.terminate();
    const out = await p;
    expect(ReceiverChain.deserialize(out.groups[0]!.chainState).next).toBe(12);
    expect(be.mode).toBe('idle');
  });

  it('a job-level error is raised exactly as inline would and does not switch the worker off', async () => {
    const { job } = await fixture();
    job.groups[0]!.chainState = new Uint8Array(3); // unparsable chain state
    const be = createWorkerDecryptBackend({ create: () => new FakeWorker('ok'), minItems: 0 });
    await expect(be.decryptBatch(job)).rejects.toBeTruthy();
    await expect(inlineDecryptBackend.decryptBatch(job)).rejects.toBeTruthy();
    expect(be.mode).not.toBe('off');
    be.terminate();
  });

  it('an idle worker is terminated by the idle timer', async () => {
    vi.useFakeTimers();
    const { job } = await fixture();
    let w!: FakeWorker;
    const be = createWorkerDecryptBackend({ create: () => (w = new FakeWorker('ok')), minItems: 0, idleMs: 500 });
    const p = be.decryptBatch(job);
    await vi.advanceTimersByTimeAsync(10);
    await p;
    expect(be.mode).toBe('worker');
    await vi.advanceTimersByTimeAsync(600);
    expect(w.terminated).toBe(true);
    expect(be.mode).toBe('idle');
  });
});

describe('yield helper', () => {
  it('yieldToEventLoop resolves on a later turn of the event loop (not within the current microtask chain)', async () => {
    let macrotask = false;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      macrotask = true;
      ch.port1.close();
    };
    ch.port2.postMessage(0); // queued before the yield: it must have run when the yield resolves
    await yieldToEventLoop();
    expect(macrotask).toBe(true);
  });

  it('SliceYielder yields only after the budget is used and starts a new slice', async () => {
    let now = 0;
    const yields = vi.fn(async () => {});
    const s = new SliceYielder(10, () => now, yields);
    now = 9;
    expect(await s.maybeYield()).toBe(false);
    now = 10;
    expect(await s.maybeYield()).toBe(true);
    expect(yields).toHaveBeenCalledTimes(1);
    now = 15;
    expect(await s.maybeYield()).toBe(false); // new slice began at 10
    now = 20;
    expect(await s.maybeYield()).toBe(true);
  });

  it('uses scheduler.yield when present', async () => {
    const y = vi.fn(async () => {});
    (globalThis as { scheduler?: unknown }).scheduler = { yield: y };
    try {
      await yieldToEventLoop();
      expect(y).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as { scheduler?: unknown }).scheduler;
    }
  });
});
