// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_PUSH_MSG, ManualEnv, isCallPushMessage } from './env';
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

describe('SW -> page call-push message', () => {
  it('has the documented shape and ignores everything else', () => {
    expect(CALL_PUSH_MSG).toBe('call-push');
    expect(isCallPushMessage({ type: 'call-push' })).toBe(true);
    for (const x of [null, undefined, 'call-push', {}, { type: 'notification-click', t: 'c' }]) expect(isCallPushMessage(x)).toBe(false);
  });
});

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

  it('announces the server build from welcome (optional field)', async () => {
    const { serverBuild } = await import('./serverBuild');
    serverBuild.value = null;
    make();
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = sockets.at(-1)!;
    s.open();
    s.recv({ ...welcome, build: 'abc123' });
    expect(serverBuild.value).toBe('abc123');
  });

  it('sends hello with cursors on open and is connected after welcome; frames are gated until then', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = sockets[0]!;
    expect(client.send({ t: 'ack', chatId: 'c', deliveredSeq: 1 })).toBe(false);
    s.open();
    expect(s.sent).toEqual([{ t: 'hello', cursors: [['chat-1', 7]], caps: ['cs'] }]);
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

  it('acks every call frame with call_seen BEFORE it is handed to onFrame (no crypto/lock in between)', async () => {
    const order: string[] = [];
    frames.length = 0;
    make({
      onFrame: (f) => {
        if (f.t === 'call') order.push(`frame:${sockets[0]!.sent.filter((x) => x.t === 'call_seen').length}`);
      },
    });
    const s = await connectOk();
    s.recv({ t: 'call', fromUser: 'u2', fromDevice: 'd2', callId: 'abc_-1', blob: 'x' });
    expect(s.sent.at(-1)).toEqual({ t: 'call_seen', callId: 'abc_-1' });
    expect(order).toEqual(['frame:1']); // the ack was already on the wire when the frame reached the consumer
    s.recv({ t: 'pong' });
    expect(s.sent.filter((x) => x.t === 'call_seen').length).toBe(1); // only call frames are acked
  });

  it('a call frame dropped by the test hook is not acked (it was never "received")', async () => {
    make({ dropIncoming: (f) => f.t === 'call' });
    const s = await connectOk();
    s.recv({ t: 'call', fromUser: 'u2', fromDevice: 'd2', callId: 'c', blob: 'x' });
    expect(s.sent.some((x) => x.t === 'call_seen')).toBe(false);
  });

  describe('fast resume', () => {
    it('visible after >20 s hidden reconnects at once, without ping or pong wait', async () => {
      const s = await connectOk();
      env.setVisible(false);
      await vi.advanceTimersByTimeAsync(21_000);
      s.sent.length = 0;
      env.setVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.sent.some((f) => f.t === 'ping')).toBe(false);
      expect(s.closed).toBe(true);
      expect(sockets.length).toBe(2);
      sockets[1]!.open();
      sockets[1]!.recv(welcome);
      expect(client.connectionState).toBe('connected');
    });
    it('a short hidden spell keeps the old behaviour (liveness ping, same socket)', async () => {
      const s = await connectOk();
      env.setVisible(false);
      await vi.advanceTimersByTimeAsync(10_000);
      env.setVisible(true);
      expect(s.sent.filter((f) => f.t === 'ping').length).toBe(1);
      expect(sockets.length).toBe(1);
    });
    it('a call push from the service worker reconnects a silent socket at once and calls onCallPush', async () => {
      let n = 0;
      make({ onCallPush: () => n++ });
      await connectOk();
      await vi.advanceTimersByTimeAsync(6_000); // nothing heard for a while
      env.fireCallPush();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(2);
      expect(n).toBe(1);
    });
    it('a call push while the socket just spoke does not drop it', async () => {
      const s = await connectOk();
      env.fireCallPush();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(1);
      expect(s.closed).toBe(false);
    });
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

  describe('connect watchdog', () => {
    it('a socket that never opens: closed after 10 s, failure recorded as "socket", retry with the normal back-off', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.connectionState).toBe('connecting');
      await vi.advanceTimersByTimeAsync(9_999);
      expect(client.connectionState).toBe('connecting');
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[0]!.closed).toBe(true);
      expect(client.connectionState).toBe('waiting');
      expect(client.diagnostic).toEqual({ failures: 1, lastFailure: 'socket' });
      await vi.advanceTimersByTimeAsync(499);
      expect(sockets.length).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.length).toBe(2);
      expect(client.connectionState).toBe('connecting');
    });

    it('a socket that opens but never sends welcome: failure recorded as "welcome"', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]!.open();
      expect(sockets[0]!.sent).toEqual([{ t: 'hello', cursors: [['chat-1', 7]], caps: ['cs'] }]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets[0]!.closed).toBe(true);
      expect(client.diagnostic).toEqual({ failures: 1, lastFailure: 'welcome' });
      expect(client.connectionState).toBe('waiting');
    });

    it('a REST pre-flight that never answers: failure "api", no socket; its late answer opens nothing', async () => {
      let release!: () => void;
      beforeConnect = () => new Promise<void>((r) => (release = r));
      client.start();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets.length).toBe(0);
      expect(client.diagnostic).toEqual({ failures: 1, lastFailure: 'api' });
      expect(client.connectionState).toBe('waiting');
      release(); // the stuck request finally answers
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(0);
      expect(client.connectionState).toBe('waiting');
    });

    it('a REST failure counts too, and the failures are reported in the state callback', async () => {
      const infos: { failures: number; lastFailure: string | null }[] = [];
      client.stop();
      beforeConnect = () => Promise.reject(new Error('down'));
      make({ onState: (_s, info) => infos.push({ failures: info.failures, lastFailure: info.lastFailure }) });
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.diagnostic).toEqual({ failures: 1, lastFailure: 'api' });
      expect(infos.at(-1)).toEqual({ failures: 1, lastFailure: 'api' });
    });

    it('frames and events of an abandoned socket are ignored', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      const old = sockets[0]!;
      old.open();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.connectionState).toBe('waiting');
      old.recv(welcome); // late
      old.onclose?.({ code: 1006 });
      expect(frames).toEqual([]);
      expect(client.connectionState).toBe('waiting');
      expect(closed).toBe(0);
      expect(client.diagnostic.failures).toBe(1);
      // the new attempt is unaffected
      await vi.advanceTimersByTimeAsync(500);
      const s = sockets[1]!;
      s.open();
      s.recv(welcome);
      expect(client.connectionState).toBe('connected');
      expect(frames).toEqual([welcome]);
    });

    it('the back-off keeps growing across watchdog failures; each attempt gets a little longer (10, 15, 20 s)', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      const waits = [500, 1000, 2000];
      const budgets = [10_000, 15_000, 20_000];
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(budgets[i]! - 1);
        expect(client.connectionState).toBe('connecting');
        await vi.advanceTimersByTimeAsync(1);
        expect(client.connectionState).toBe('waiting');
        expect(client.diagnostic.failures).toBe(i + 1);
        const n = sockets.length;
        await vi.advanceTimersByTimeAsync(waits[i]! - 1);
        expect(sockets.length).toBe(n);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets.length).toBe(n + 1);
      }
    });

    it('a welcome resets the failure count, the diagnostic and the back-off', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(10_000 + 500);
      await vi.advanceTimersByTimeAsync(15_000 + 1000);
      expect(client.diagnostic.failures).toBe(2);
      const s = sockets.at(-1)!;
      s.open();
      s.recv(welcome);
      expect(client.diagnostic).toEqual({ failures: 0, lastFailure: null });
      // the watchdog is gone: a quiet connection is not torn down
      await vi.advanceTimersByTimeAsync(24_000);
      expect(client.connectionState).toBe('connected');
      s.drop();
      const n = sockets.length;
      await vi.advanceTimersByTimeAsync(500);
      expect(sockets.length).toBe(n + 1); // back to 0.5 s
    });

    it('a close before welcome (refused upgrade) counts as a failure too', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]!.drop();
      expect(client.diagnostic).toEqual({ failures: 1, lastFailure: 'socket' });
      await vi.advanceTimersByTimeAsync(500);
      sockets[1]!.open();
      sockets[1]!.drop();
      expect(client.diagnostic).toEqual({ failures: 2, lastFailure: 'welcome' });
    });

    it('manualRetry connects at once, even while a stuck attempt or a back-off is running; a connected socket is untouched', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      const stuck = sockets[0]!;
      client.manualRetry();
      await vi.advanceTimersByTimeAsync(0);
      expect(stuck.closed).toBe(true);
      expect(sockets.length).toBe(2);
      sockets[1]!.drop(); // waiting 0.5 s
      client.manualRetry();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(3);
      await vi.advanceTimersByTimeAsync(5000 - 1); // the old retry timer is gone: no extra socket
      expect(sockets.length).toBe(3);
      const s = sockets[2]!;
      s.open();
      s.recv(welcome);
      client.manualRetry();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(3);
      expect(s.closed).toBe(false);
    });

    it('forceReconnect while an attempt is still in its pre-flight abandons it: no second socket next to the retry\'s', async () => {
      let release!: () => void;
      beforeConnect = () => new Promise<void>((r) => (release = r));
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.connectionState).toBe('connecting');
      client.forceReconnect();
      beforeConnect = undefined;
      release(); // the abandoned pre-flight answers late
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.length).toBe(0);
      await vi.advanceTimersByTimeAsync(500);
      expect(sockets.length).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets.length).toBeGreaterThanOrEqual(1);
      expect(sockets.slice(0, -1).every((s) => s.closed)).toBe(true); // never two live sockets
    });

    it('stop() ends the failure streak: a restart (unlock) does not start as "unreachable"', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(15_000); // the second attempt gets 15 s
      expect(client.diagnostic.failures).toBe(2);
      client.stop();
      expect(client.diagnostic).toEqual({ failures: 0, lastFailure: null });
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.diagnostic.failures).toBe(0);
    });

    it('leaves no timers behind: only the ping timer while connected, none after stop()', async () => {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1); // the watchdog
      sockets[0]!.open();
      sockets[0]!.recv(welcome);
      expect(vi.getTimerCount()).toBe(1); // the ping interval
      client.stop();
      expect(vi.getTimerCount()).toBe(0);
      client.start();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.connectionState).toBe('waiting');
      expect(vi.getTimerCount()).toBe(1); // the retry timer
      client.stop();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
