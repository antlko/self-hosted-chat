// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManualEnv } from './env';
import type { ClientFrame, ServerFrame } from './types';
import { type ConnectionState, WsClient, type WebSocketLike } from './ws';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: ClientFrame[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  send(d: string): void {
    this.sent.push(JSON.parse(d) as ClientFrame);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  recv(f: ServerFrame): void {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

const welcome: ServerFrame = { t: 'welcome', serverTime: 1, userId: 'u', deviceId: 'd' };

describe('WsClient', () => {
  let sockets: FakeSocket[];
  let env: ManualEnv;
  let states: ConnectionState[];
  let frames: ServerFrame[];
  let cursors: [string, number][];
  let beforeConnect: (() => Promise<void>) | undefined;
  let client: WsClient;
  let closed: number;

  const make = (extra: Partial<ConstructorParameters<typeof WsClient>[0]> = {}) => {
    client = new WsClient({
      url: 'ws://x/ws',
      factory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      env,
      random: () => 0.5, // no jitter: delays are exactly 500, 1000, ...
      cursors: () => cursors,
      onFrame: (f) => frames.push(f),
      onState: (s) => states.push(s),
      onClosed: () => closed++,
      beforeConnect: () => beforeConnect?.() ?? Promise.resolve(),
      ...extra,
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    env = new ManualEnv();
    states = [];
    frames = [];
    cursors = [['chat-1', 7]];
    beforeConnect = undefined;
    closed = 0;
    make();
  });
  afterEach(() => {
    client.stop();
    vi.useRealTimers();
  });

  const connectOk = async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = sockets.at(-1)!;
    s.open();
    s.recv(welcome);
    return s;
  };

  it('sends hello with cursors on open and is connected after welcome; frames are gated until then', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = sockets[0]!;
    expect(client.send({ t: 'ack', chatId: 'c', deliveredSeq: 1 })).toBe(false);
    s.open();
    expect(s.sent).toEqual([{ t: 'hello', cursors: [['chat-1', 7]] }]);
    expect(client.send({ t: 'ack', chatId: 'c', deliveredSeq: 1 })).toBe(false); // not welcomed yet
    s.recv(welcome);
    expect(client.connectionState).toBe('connected');
    expect(client.send({ t: 'ack', chatId: 'c', deliveredSeq: 1 })).toBe(true);
    expect(frames).toEqual([welcome]);
  });

  it('reconnects with 0.5 s, 1 s, 2 s ... backoff and resets after a welcome', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    for (const expected of [500, 1000, 2000, 4000]) {
      sockets.at(-1)!.drop(); // never welcomed
      expect(client.connectionState).toBe('waiting');
      const n = sockets.length;
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(sockets.length).toBe(n);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.length).toBe(n + 1);
    }
    const s = sockets.at(-1)!;
    s.open();
    s.recv(welcome);
    expect(closed).toBe(0);
    s.drop();
    expect(closed).toBe(1);
    const n = sockets.length;
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets.length).toBe(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets.length).toBe(n + 1); // back to 0.5 s
  });

  it('caps the delay at 30 s', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 8; i++) {
      sockets.at(-1)!.drop();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    const n = sockets.length;
    sockets.at(-1)!.drop();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sockets.length).toBe(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets.length).toBe(n + 1);
  });

  it.each([
    ['online', () => env.fireOnline()],
    ['pageshow', () => env.firePageShow()],
    ['visibility visible', () => env.setVisible(true)],
  ])('%s triggers an immediate retry while backing off', async (_n, fire) => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1]!.drop(); // now waiting 1 s
    const n = sockets.length;
    fire();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets.length).toBe(n + 1);
    // the old timer must not produce a second attempt
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets.length).toBe(n + 1);
  });

  it('hidden visibility does not retry', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.drop();
    env.setVisible(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets.length).toBe(1);
  });

  it('pings every 25 s and reconnects when the pong does not arrive', async () => {
    const s = await connectOk();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(s.sent.filter((f) => f.t === 'ping').length).toBe(1);
    s.recv({ t: 'pong' });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(s.sent.filter((f) => f.t === 'ping').length).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000); // no pong within 10 s
    expect(s.closed).toBe(true);
    expect(client.connectionState).toBe('waiting');
    await vi.advanceTimersByTimeAsync(600);
    expect(sockets.length).toBe(2);
  });

  it('visibility/pageshow while connected probes liveness with a ping', async () => {
    const s = await connectOk();
    env.firePageShow();
    expect(s.sent.filter((f) => f.t === 'ping').length).toBe(1);
  });

  it('beforeConnect failures back off and retry; hook can fail then succeed', async () => {
    let n = 0;
    beforeConnect = async () => {
      if (n++ < 2) throw new Error('login failed');
    };
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets.length).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets.length).toBe(1);
  });

  it('test hook can drop incoming frames, malformed frames are ignored, stop() closes', async () => {
    client.stop();
    frames = [];
    make({ dropIncoming: (f) => f.t === 'msg' });
    const s = await connectOk();
    s.recv({ t: 'msg', chatId: 'c', seq: 1, from: 'd', clientMsgId: 'x', envelope: 'e', ts: 1 });
    s.onmessage?.({ data: 'not json' });
    s.onmessage?.({ data: new ArrayBuffer(2) });
    s.recv({ t: 'pong' });
    expect(frames.map((f) => f.t)).toEqual(['welcome', 'pong']);
    client.stop();
    expect(s.closed).toBe(true);
    expect(client.connectionState).toBe('stopped');
    expect(client.send({ t: 'ping' })).toBe(false);
  });
});
