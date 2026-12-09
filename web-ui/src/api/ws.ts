import { announceBuild } from './serverBuild';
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

/** Which step of a connection attempt failed: the REST pre-flight (session check / silent login), the WebSocket handshake, or the server's `welcome`. */
export type ConnectPhase = 'api' | 'socket' | 'welcome';
/** Read-only diagnostic: attempts that failed in a row since the last `welcome`, and the step the latest one failed at. */
export interface ConnectionDiagnostic {
  failures: number;
  lastFailure: ConnectPhase | null;
}

export interface WsClientOptions {
  url: string;
  factory: WebSocketFactory;
  env: EnvSources;
  timers?: Timers;
  random?: () => number;
  /** Cursors for `hello`: [[chatId, lastContiguousStoredSeq]]. */
  cursors: () => [string, number][];
  onFrame: (f: ServerFrame) => void;
  onState: (s: ConnectionState, info: { attempt: number; retryInMs?: number } & ConnectionDiagnostic) => void;
  /** Runs before every connection attempt (e.g. silent re-login). Throwing = attempt failed. */
  beforeConnect?: () => Promise<void>;
  /** Called when a connection that reached `welcome` closes. */
  onClosed?: () => void;
  pingMs?: number;
  pongTimeoutMs?: number;
  /** Connect watchdog: one attempt (pre-flight + handshake + `welcome`) must finish within this; grows by 5 s per failure in a row, capped at 3x (default 10000). */
  connectTimeoutMs?: number;
  /** Called when the service worker showed a call push (after the page already reconnected). For the calls feature; optional. */
  onCallPush?: () => void;
  /** Test hook: return true to silently drop an incoming frame (simulates network loss of one frame). */
  dropIncoming?: (f: ServerFrame) => boolean;
}

const OPEN = 1;
export const PING_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
export const CONNECT_TIMEOUT_MS = 10_000;
/** Hidden at least this long: the socket is presumed dead (frozen/throttled page), so becoming visible reconnects at once. */
export const LONG_HIDDEN_MS = 20_000;
/** A call push while the socket spoke within this window leaves it alone (it is alive; reconnecting would drop signalling). */
const ALIVE_MS = 5_000;

/** WebSocket connection manager: hello, reconnect with backoff, app-level ping, immediate retry triggers. */
export class WsClient {
  private state: ConnectionState = 'stopped';
  private ws: WebSocketLike | null = null;
  private readonly backoff: Backoff;
  private readonly timers: Timers;
  private retryTimer: unknown;
  private pingTimer: unknown;
  private pongTimer: unknown;
  private connTimer: unknown;
  private phase: ConnectPhase = 'api';
  private failures = 0;
  private lastFailure: ConnectPhase | null = null;
  private gen = 0; // bumps on every (re)start so stale async continuations die
  private unsubs: (() => void)[] = [];
  private retryAt = 0;
  private hiddenAt = 0; // 0 = visible
  private lastIn = 0;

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
      this.o.env.onVisibility((v) => this.onVisibility(v)),
    ];
    const cp = this.o.env.onCallPush?.(() => this.onCallPush());
    if (cp) this.unsubs.push(cp);
    this.gen++;
    void this.connect();
  }

  stop(): void {
    this.gen++;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.clearTimers();
    this.detach(1000);
    this.failures = 0; // a deliberate stop (lock, logout) ends the streak: the next start must not begin as "unreachable"
    this.lastFailure = null;
    this.setState('stopped');
  }

  /** Drop the current socket and reconnect (backoff applies). Used by tests and on liveness failure. */
  forceReconnect(): void {
    if (this.state === 'stopped') return;
    this.gen++; // an attempt that is still in flight (pre-flight / handshake) is abandoned: it must not open a socket next to the retry's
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

  private onVisibility(v: boolean): void {
    if (!v) {
      this.hiddenAt ||= Date.now();
      return;
    }
    const long = this.hiddenAt > 0 && Date.now() - this.hiddenAt >= LONG_HIDDEN_MS;
    this.hiddenAt = 0;
    if (long && this.state === 'connected') this.reconnectNow();
    else this.retryNow();
  }

  /** The SW showed a call push: the socket missed the ring, so do not wait for a ping/pong round trip. */
  private onCallPush(): void {
    if (this.state === 'connected' && Date.now() - this.lastIn > ALIVE_MS) this.reconnectNow();
    else this.retryNow();
    this.o.onCallPush?.();
  }

  /** Drop the socket and connect right now (no back-off, no pong wait). */
  private reconnectNow(): void {
    if (this.state === 'stopped') return;
    this.gen++;
    this.clearTimers();
    this.detach(4000);
    void this.connect();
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

  /** Failures in a row since the last `welcome` and where the latest one happened. */
  get diagnostic(): ConnectionDiagnostic {
    return { failures: this.failures, lastFailure: this.lastFailure };
  }

  /**
   * "Try again" from the UI: abandon whatever is going on (a stuck attempt included) and connect right now, without waiting for the back-off.
   * A connected socket is left alone.
   */
  manualRetry(): void {
    if (this.state === 'stopped' || this.state === 'connected') return;
    this.gen++; // the abandoned attempt can neither open a socket nor deliver a late frame
    this.clearTimers();
    this.detach(4000);
    void this.connect();
  }

  /** Milliseconds until the next scheduled attempt (0 if none). */
  get retryInMs(): number {
    return this.state === 'waiting' ? Math.max(0, this.retryAt - Date.now()) : 0;
  }

  private setState(s: ConnectionState, retryInMs?: number): void {
    this.state = s;
    this.o.onState(s, { attempt: this.backoff.attempts, retryInMs, failures: this.failures, lastFailure: this.lastFailure });
  }

  private clearTimers(): void {
    this.timers.clearTimeout(this.retryTimer);
    this.timers.clearInterval(this.pingTimer);
    this.timers.clearTimeout(this.pongTimer);
    this.timers.clearTimeout(this.connTimer);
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
    this.phase = 'api';
    this.setState('connecting');
    this.armWatchdog(gen);
    try {
      await this.o.beforeConnect?.();
    } catch {
      if (gen === this.gen) this.failAttempt('api');
      return;
    }
    if (gen !== this.gen) return;
    this.phase = 'socket';
    let ws: WebSocketLike;
    try {
      ws = this.o.factory(this.o.url);
    } catch {
      this.failAttempt('socket');
      return;
    }
    this.ws = ws;
    let welcomed = false;
    ws.onopen = () => {
      if (gen !== this.gen || this.ws !== ws) return;
      this.phase = 'welcome';
      this.send({ t: 'hello', cursors: this.o.cursors(), caps: ['cs'] });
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
      this.lastIn = Date.now();
      if (this.o.dropIncoming?.(f)) return;
      if (f.t === 'call') this.send({ t: 'call_seen', callId: f.callId }); // transport ack first: before any decrypt/lock
      if (f.t === 'welcome' && !welcomed) {
        welcomed = true;
        this.timers.clearTimeout(this.connTimer);
        this.failures = 0;
        this.lastFailure = null;
        this.backoff.reset();
        this.setState('connected');
        announceBuild(f.build);
        this.timers.clearInterval(this.pingTimer);
        this.pingTimer = this.timers.setInterval(() => this.sendPing(), this.o.pingMs ?? PING_MS);
      }
      this.o.onFrame(f);
    };
    const closed = () => {
      if (gen !== this.gen || this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (welcomed) {
        this.o.onClosed?.();
        this.scheduleRetry();
      } else this.failAttempt(this.phase === 'welcome' ? 'welcome' : 'socket');
    };
    ws.onclose = closed;
    ws.onerror = () => {
      /* a close event always follows; nothing to do */
    };
  }

  /** One timer over the whole attempt: a socket (or a REST call) that never answers must not leave the UI at "Connecting" forever. */
  private armWatchdog(gen: number): void {
    const base = this.o.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    const ms = Math.min(base * 3, base + 5000 * this.failures);
    this.timers.clearTimeout(this.connTimer);
    this.connTimer = this.timers.setTimeout(() => {
      if (gen !== this.gen || this.state !== 'connecting') return;
      this.gen++; // a late answer of the abandoned attempt (REST result, socket event) is ignored from here on
      this.failAttempt(this.phase);
    }, ms);
  }

  private failAttempt(phase: ConnectPhase): void {
    this.failures++;
    this.lastFailure = phase;
    this.scheduleRetry();
  }

  private sendPing(): void {
    if (!this.send({ t: 'ping' })) return;
    this.timers.clearTimeout(this.pongTimer);
    this.pongTimer = this.timers.setTimeout(() => this.forceReconnect(), this.o.pongTimeoutMs ?? PONG_TIMEOUT_MS);
  }

  private scheduleRetry(): void {
    if (this.state === 'stopped') return;
    this.timers.clearTimeout(this.connTimer);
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
