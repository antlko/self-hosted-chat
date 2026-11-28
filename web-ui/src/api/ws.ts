import { type Timers, realTimers } from '../engine/util';
import { Backoff } from './backoff';
import type { EnvSources } from './env';
import type { ClientFrame, ServerFrame } from './types';

/** The subset of the WebSocket API we use. Browser WebSocket and the `ws` package both satisfy it. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WebSocketFactory = (url: string) => WebSocketLike;

/**
 * stopped: not running. connecting: socket being opened / waiting for `welcome`.
 * connected: `welcome` received. waiting: backing off before the next attempt.
 */
export type ConnectionState = 'stopped' | 'connecting' | 'connected' | 'waiting';

export interface WsClientOptions {
  url: string;
  factory: WebSocketFactory;
  env: EnvSources;
  timers?: Timers;
  random?: () => number;
  /** Cursors for `hello`: [[chatId, lastContiguousStoredSeq]]. */
  cursors: () => [string, number][];
  onFrame: (f: ServerFrame) => void;
  onState: (s: ConnectionState, info: { attempt: number; retryInMs?: number }) => void;
  /** Runs before every connection attempt (e.g. silent re-login). Throwing = attempt failed. */
  beforeConnect?: () => Promise<void>;
  /** Called when a connection that reached `welcome` closes. */
  onClosed?: () => void;
  pingMs?: number;
  pongTimeoutMs?: number;
  /** Test hook: return true to silently drop an incoming frame (simulates network loss of one frame). */
  dropIncoming?: (f: ServerFrame) => boolean;
}

const OPEN = 1;
export const PING_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;

/** WebSocket connection manager: hello, reconnect with backoff, app-level ping, immediate retry triggers. */
export class WsClient {
  private state: ConnectionState = 'stopped';
  private ws: WebSocketLike | null = null;
  private readonly backoff: Backoff;
  private readonly timers: Timers;
  private retryTimer: unknown;
  private pingTimer: unknown;
  private pongTimer: unknown;
  private gen = 0; // bumps on every (re)start so stale async continuations die
  private unsubs: (() => void)[] = [];
  private retryAt = 0;

  constructor(private readonly o: WsClientOptions) {
    this.timers = o.timers ?? realTimers;
    this.backoff = new Backoff(o.random ?? Math.random);
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  start(): void {
    if (this.state !== 'stopped') return;
    this.unsubs = [
      this.o.env.onOnline(() => this.retryNow()),
      this.o.env.onPageShow(() => this.retryNow()),
      this.o.env.onVisibility((v) => v && this.retryNow()),
    ];
    this.gen++;
    void this.connect();
  }

  stop(): void {
    this.gen++;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.clearTimers();
    this.detach(1000);
    this.setState('stopped');
  }

  /** Drop the current socket and reconnect (backoff applies). Used by tests and on liveness failure. */
  forceReconnect(): void {
    if (this.state === 'stopped') return;
    this.detach(4000);
    this.clearTimers();
    this.scheduleRetry();
  }

  send(f: ClientFrame): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN || (this.state !== 'connected' && f.t !== 'hello')) return false;
    try {
      ws.send(JSON.stringify(f));
      return true;
    } catch {
      return false;
    }
  }

  /** online/visible/pageshow: skip the backoff wait, or probe liveness of a connection that may be half-dead. */
  retryNow(): void {
    if (this.state === 'waiting') {
      this.timers.clearTimeout(this.retryTimer);
      void this.connect();
    } else if (this.state === 'connected') {
      this.sendPing();
    }
  }

  /** Milliseconds until the next scheduled attempt (0 if none). */
  get retryInMs(): number {
    return this.state === 'waiting' ? Math.max(0, this.retryAt - Date.now()) : 0;
  }

  private setState(s: ConnectionState, retryInMs?: number): void {
    this.state = s;
    this.o.onState(s, { attempt: this.backoff.attempts, retryInMs });
  }

  private clearTimers(): void {
    this.timers.clearTimeout(this.retryTimer);
    this.timers.clearInterval(this.pingTimer);
    this.timers.clearTimeout(this.pongTimer);
  }

  private detach(code: number): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close(code);
    } catch {
      /* already closed */
    }
  }

  private async connect(): Promise<void> {
    const gen = this.gen;
    this.setState('connecting');
    try {
      await this.o.beforeConnect?.();
    } catch {
      if (gen === this.gen) this.scheduleRetry();
      return;
    }
    if (gen !== this.gen) return;
    let ws: WebSocketLike;
    try {
      ws = this.o.factory(this.o.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    let welcomed = false;
    ws.onopen = () => {
      if (gen !== this.gen || this.ws !== ws) return;
      this.send({ t: 'hello', cursors: this.o.cursors() });
    };
    ws.onmessage = (ev) => {
      if (gen !== this.gen || this.ws !== ws || typeof ev.data !== 'string') return;
      let f: ServerFrame;
      try {
        f = JSON.parse(ev.data) as ServerFrame;
      } catch {
        return;
      }
      if (!f || typeof f.t !== 'string') return;
      this.timers.clearTimeout(this.pongTimer);
      if (this.o.dropIncoming?.(f)) return;
      if (f.t === 'welcome' && !welcomed) {
        welcomed = true;
        this.backoff.reset();
        this.setState('connected');
        this.timers.clearInterval(this.pingTimer);
        this.pingTimer = this.timers.setInterval(() => this.sendPing(), this.o.pingMs ?? PING_MS);
      }
      this.o.onFrame(f);
    };
    const closed = () => {
      if (gen !== this.gen || this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (welcomed) this.o.onClosed?.();
      this.scheduleRetry();
    };
    ws.onclose = closed;
    ws.onerror = () => {
      /* a close event always follows; nothing to do */
    };
  }

  private sendPing(): void {
    if (!this.send({ t: 'ping' })) return;
    this.timers.clearTimeout(this.pongTimer);
    this.pongTimer = this.timers.setTimeout(() => this.forceReconnect(), this.o.pongTimeoutMs ?? PONG_TIMEOUT_MS);
  }

  private scheduleRetry(): void {
    if (this.state === 'stopped') return;
    this.detach(4000);
    const ms = this.backoff.next();
    this.retryAt = Date.now() + ms;
    this.setState('waiting', ms);
    const gen = this.gen;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = this.timers.setTimeout(() => {
      if (gen === this.gen) void this.connect();
    }, ms);
  }
}
