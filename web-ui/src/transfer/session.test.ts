import { afterEach, describe, expect, it } from 'vitest';
import { xferViews } from './manager';
import { FakePeer, MemSink, Wire, bytesOf } from './harness.test-util';
import { ACK_EVERY, CHUNK, HIGH_WATER, WINDOW, parseXferCallId } from './proto';

const until = async (f: () => boolean, ms = 8000): Promise<void> => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('condition not met: ' + f.toString());
    await new Promise((r) => setTimeout(r, 5));
  }
};
const view = (id: string) => xferViews.value[id];

async function start(size: number, o: { sink?: MemSink } = {}) {
  const w = new Wire();
  const { A, B } = await w.init();
  const data = bytesOf(size);
  const file = new File([data], 'a.bin');
  const id = await A.mgr.offer('chat', 'B', file, 'a.bin');
  const body = A.offered[0]!.body;
  const sink = o.sink ?? new MemSink();
  expect(B.mgr.accept({ body, senderUserId: 'A' }, sink)).toBe(true);
  return { w, A, B, data, id, sink, body };
}

afterEach(() => {
  FakePeer.blackhole = false;
  xferViews.value = {};
});

describe('direct transfer, happy path', () => {
  it('moves a file between two browsers, byte for byte, and both ends say done', async () => {
    const { id, sink, data } = await start(CHUNK * 5 + 123);
    await until(() => view(id)?.phase === 'done');
    expect(sink.closed).toBe(true);
    expect(sink.aborted).toBe(false);
    expect(sink.total()).toEqual(data);
    expect(view(id)!.bytes).toBe(data.length);
  });

  it('an empty file works', async () => {
    const { id, sink } = await start(0);
    await until(() => view(id)?.phase === 'done');
    expect(sink.closed).toBe(true);
    expect(sink.bytes).toBe(0);
  });

  it('reports whether the path is direct or through a relay', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    B.mgr.accept({ body: A.offered[0]!.body, senderUserId: 'A' }, new MemSink());
    await until(() => view(id)?.phase === 'done');
    expect(['direct', 'relay']).toContain(view(id)!.via);
    expect(view(id)!.via).toBe('direct');
  });
});

describe('back-pressure: the server and the memory are not the buffers', () => {
  it('the sender never queues more than the high-water mark plus one chunk, and never runs more than WINDOW ahead of the disk', async () => {
    const sink = new MemSink();
    sink.delayMs = 2; // a slow disk
    const size = 40 * 1024 * 1024;
    const { A, id, w } = await start(size, { sink });
    await until(() => (A.peers[0]?.dc?.peak ?? 0) > 0);
    let maxAhead = 0;
    const t = setInterval(() => {
      const dc = A.peers[0]?.dc;
      if (dc) maxAhead = Math.max(maxAhead, dc.sentBytes - sink.bytes);
    }, 2);
    await until(() => view(id)?.phase === 'done', 60_000);
    clearInterval(t);
    const dc = A.peers[0]!.dc!;
    expect(dc.peak).toBeLessThanOrEqual(HIGH_WATER + CHUNK);
    // sent - written stays inside the window (plus what is in flight between two acks)
    expect(maxAhead).toBeLessThanOrEqual(WINDOW + HIGH_WATER + 2 * CHUNK);
    expect(sink.bytes).toBe(size);
    void w;
  }, 70_000);

  it('the signalling uses only a handful of relay frames, whatever the file size', async () => {
    const { A, B, id } = await start(8 * 1024 * 1024);
    await until(() => view(id)?.phase === 'done');
    expect(A.frames + B.frames).toBeLessThan(15);
  });
});

describe('failure and cancel paths', () => {
  it('decline: the sender learns it and the sink is never touched', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    B.mgr.decline({ body: A.offered[0]!.body, senderUserId: 'A' });
    await until(() => view(id)?.phase === 'declined');
  });

  it('the receiver cancelling mid-way stops the sender and aborts the sink', async () => {
    const sink = new MemSink();
    sink.delayMs = 5;
    const { A, B, id } = await start(30 * 1024 * 1024, { sink });
    await until(() => (view(id)?.bytes ?? 0) > 0 && view(id)!.phase === 'transferring');
    B.mgr.cancel(id);
    await until(() => sink.aborted);
    await until(() => !A.mgr.canServe(id) || view(id)?.phase === 'canceled' || view(id)?.phase === 'failed');
    expect(sink.closed).toBe(false);
  }, 30_000);

  it('a disk error on the receiver fails the transfer and tells the sender', async () => {
    const sink = new MemSink();
    sink.failWrites = true;
    const { id } = await start(CHUNK * 3, { sink });
    await until(() => view(id)?.phase === 'failed' || view(id)?.phase === 'canceled');
    expect(sink.aborted).toBe(true);
    expect(sink.closed).toBe(false);
  });

  it('a sender that never answers: the receiver gives up with peer_gone', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    w.drop = true; // the accept never arrives
    const sink = new MemSink();
    const g = globalThis as { setTimeout: typeof setTimeout };
    const real = g.setTimeout;
    // fast-forward the 28 s offer wait
    g.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms && ms >= 4000 ? Math.min(ms, 60) : ms)) as typeof setTimeout;
    try {
      B.mgr.accept({ body: A.offered[0]!.body, senderUserId: 'A' }, sink);
      await until(() => view(id)?.phase === 'failed');
    } finally {
      g.setTimeout = real;
    }
    expect(view(id)!.error).toBe('peer_gone');
    expect(sink.aborted).toBe(true);
  });

  it('a link that never comes up fails with connect (the file stays offered for a retry)', async () => {
    FakePeer.blackhole = true;
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    // both sides share one view map in this process, and the second one to give up is told "hangup" by the first: look at what was ever written
    const seen: { phase: string; error?: string }[] = [];
    const off = xferViews.subscribe((m) => m[id] && seen.push({ phase: m[id]!.phase, error: m[id]!.error }));
    const g = globalThis as { setTimeout: typeof setTimeout };
    const real = g.setTimeout;
    g.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms && ms >= 4000 ? Math.min(ms, 80) : ms)) as typeof setTimeout;
    try {
      B.mgr.accept({ body: A.offered[0]!.body, senderUserId: 'A' }, new MemSink());
      await until(() => seen.some((x) => x.phase === 'failed'));
    } finally {
      g.setTimeout = real;
      off();
    }
    expect(seen.find((x) => x.phase === 'failed')!.error).toBe('connect');
    expect(A.mgr.canServe(id)).toBe(true);
  });

  it('after a failed attempt the receiver can accept again and it works', async () => {
    const sink1 = new MemSink();
    sink1.failWrites = true;
    const { A, B, id, body } = await start(CHUNK * 2, { sink: sink1 });
    await until(() => view(id)?.phase === 'failed' || view(id)?.phase === 'canceled');
    await new Promise((r) => setTimeout(r, 400));
    const sink2 = new MemSink();
    expect(B.mgr.accept({ body, senderUserId: 'A' }, sink2)).toBe(true);
    await until(() => view(id)?.phase === 'done');
    expect(sink2.bytes).toBe(CHUNK * 2);
    expect(A.mgr.canServe(id)).toBe(true);
  });
});

describe('a hostile or confused peer', () => {
  it('frames for an id nobody offered are ignored (no session, no work)', async () => {
    const w = new Wire();
    const { A } = await w.init();
    await A.mgr.onRelay({ fromUser: 'B', callId: 'xf:nothing12345.abcdefgh', blob: new Uint8Array(200) });
    expect(xferViews.value['nothing12345']).toBeUndefined();
    expect(A.peers).toHaveLength(0);
  });

  it('a forged accept (not signed by the peer) does not start a transfer', async () => {
    const w = new Wire();
    const { A } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    await A.mgr.onRelay({ fromUser: 'B', callId: `xf:${id}.abcdefgh`, blob: new Uint8Array(150).fill(7) });
    expect(A.peers).toHaveLength(0);
    expect(view(id)!.phase).toBe('offered');
  });

  it('an accept from someone else than the chat peer is ignored', async () => {
    const w = new Wire();
    const { A } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    await A.mgr.onRelay({ fromUser: 'MALLORY', callId: `xf:${id}.abcdefgh`, blob: new Uint8Array(150) });
    expect(A.peers).toHaveLength(0);
  });

  it('at most 3 transfers run at once per side', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    FakePeer.blackhole = true;
    const bodies = [];
    for (let i = 0; i < 4; i++) {
      await A.mgr.offer('chat', 'B', new File([bytesOf(10)], `f${i}`), `f${i}`);
      bodies.push(A.offered[i]!.body);
    }
    const ok = bodies.map((b) => B.mgr.accept({ body: b, senderUserId: 'A' }, new MemSink()));
    expect(ok).toEqual([true, true, true, false]);
    B.mgr.shutdown();
    A.mgr.shutdown();
  });

  it('withdrawing an offer makes later accepts do nothing', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    A.mgr.withdraw(id);
    expect(A.mgr.canServe(id)).toBe(false);
    B.mgr.accept({ body: A.offered[0]!.body, senderUserId: 'A' }, new MemSink());
    await new Promise((r) => setTimeout(r, 300));
    expect(A.peers).toHaveLength(0);
    B.mgr.shutdown();
  });
});

describe('attempts and replays', () => {
  it('every attempt has its own relay call id, so a retry never reuses a key/nonce of an earlier one', async () => {
    const sink1 = new MemSink();
    sink1.failWrites = true;
    const { w, B, id, body } = await start(CHUNK * 2, { sink: sink1 });
    await until(() => view(id)?.phase === 'failed' || view(id)?.phase === 'canceled');
    await new Promise((r) => setTimeout(r, 400));
    expect(B.mgr.accept({ body, senderUserId: 'A' }, new MemSink())).toBe(true);
    await until(() => view(id)?.phase === 'done');
    const accepts = new Set(w.log.filter((f) => f.from === 'B').map((f) => f.callId));
    expect(accepts.size).toBe(2);
    for (const c of accepts) expect(parseXferCallId(c)?.xferId).toBe(id);
  });

  it('a captured accept of an earlier attempt, replayed later, starts nothing', async () => {
    const { w, A, id } = await start(CHUNK);
    await until(() => view(id)?.phase === 'done');
    await new Promise((r) => setTimeout(r, 300));
    const firstAccept = w.log.find((f) => f.from === 'B')!;
    const before = A.peers.length;
    await A.mgr.onRelay({ fromUser: 'B', callId: firstAccept.callId, blob: firstAccept.blob });
    await new Promise((r) => setTimeout(r, 100));
    expect(A.peers.length).toBe(before);
  });

  it('a new attempt replaces a stuck old one on the sender', async () => {
    FakePeer.blackhole = true; // attempt 1 never connects and stays "connecting" on the sender
    const w = new Wire();
    const { A, B } = await w.init();
    const id = await A.mgr.offer('chat', 'B', new File([bytesOf(CHUNK)], 'x'), 'x');
    const body = A.offered[0]!.body;
    B.mgr.accept({ body, senderUserId: 'A' }, new MemSink());
    await until(() => A.peers.length === 1);
    B.mgr.cancel(id); // the receiver gives up and starts over
    FakePeer.blackhole = false;
    await new Promise((r) => setTimeout(r, 300));
    const sink = new MemSink();
    expect(B.mgr.accept({ body, senderUserId: 'A' }, sink)).toBe(true);
    await until(() => view(id)?.phase === 'done');
    expect(sink.bytes).toBe(CHUNK);
  });
});

describe('a flooding sender cannot fill the receiver', () => {
  it('an honest sender stops at the window while the disk is stuck, and the transfer survives', async () => {
    const sink = new MemSink();
    sink.delayMs = 60_000; // the disk does not answer
    const { A, id } = await start(WINDOW * 3, { sink });
    await until(() => (A.peers[0]?.dc?.sentBytes ?? 0) >= WINDOW);
    await new Promise((r) => setTimeout(r, 300));
    const sent = A.peers[0]!.dc!.sentBytes;
    expect(sent).toBeLessThanOrEqual(WINDOW + HIGH_WATER + 4 * CHUNK);
    expect(view(id)!.phase).toBe('transferring');
    A.mgr.shutdown();
  }, 30_000);

  it('a peer that ignores the window is cut off (protocol), not buffered', async () => {
    const sink = new MemSink();
    sink.delayMs = 60_000;
    const { A, B, id } = await start(WINDOW * 4, { sink });
    await until(() => (A.peers[0]?.dc?.sentBytes ?? 0) >= WINDOW);
    const dc = A.peers[0]!.dc!;
    for (let i = 0; i < (WINDOW + ACK_EVERY) / CHUNK + 16 && dc.readyState === 'open'; i++) dc.send(new Uint8Array(CHUNK));
    await until(() => view(id)?.phase === 'failed' || view(id)?.phase === 'canceled', 10_000);
    expect(sink.aborted).toBe(true);
    B.mgr.shutdown();
  }, 30_000);
});

describe('a second tap on Accept', () => {
  it('aborts the extra save target instead of leaking it', async () => {
    const w = new Wire();
    const { A, B } = await w.init();
    FakePeer.blackhole = true;
    await A.mgr.offer('chat', 'B', new File([bytesOf(10)], 'x'), 'x');
    const body = A.offered[0]!.body;
    const s1 = new MemSink();
    const s2 = new MemSink();
    expect(B.mgr.accept({ body, senderUserId: 'A' }, s1)).toBe(true);
    expect(B.mgr.accept({ body, senderUserId: 'A' }, s2)).toBe(false);
    expect(s2.aborted).toBe(true);
    expect(s1.aborted).toBe(false);
    B.mgr.shutdown();
    A.mgr.shutdown();
  });
});
