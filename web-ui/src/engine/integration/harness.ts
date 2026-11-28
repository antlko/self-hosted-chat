/// <reference types="node" />
/** Test harness: real Go server + Postgres database per test file, Node clients (fetch with cookie jar, `ws` sockets). */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import WebSocket from 'ws';
import { ManualEnv } from '../../api/env';
import type { FetchLike } from '../../api/http';
import type { WebSocketFactory, WebSocketLike } from '../../api/ws';
import { Engine } from '../engine';
import { MemoryLocks } from '../locks';
import type { ChatSummary, EngineEvents, EngineOptions, MessageView } from '../types';
import { MemoryStore } from '../../store/memory';
import type { LocalStore, StoreOp } from '../../store/types';

export const itEnv = () => inject('itEnv');
export const skipReason = (): string | undefined => itEnv().skip;

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 20_000, everyMs = 25): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}${last ? ` (last error: ${String(last)})` : ''}`);
    await sleep(everyMs);
  }
}

export interface ServerHandle {
  url: string;
  origin: string;
  db: string;
  setupToken: string;
  /** Hard-kill the process (SIGKILL), like a crash. */
  kill(): Promise<void>;
  /** Start again on the same port and database (after kill() or stop()). */
  start(): Promise<void>;
  stop(): Promise<void>;
  sql(query: string): string;
}

export function psql(db: string, query: string): string {
  const { container } = itEnv();
  const r = spawnSync('docker', ['exec', container!, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-d', db, '-At', '-c', query], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** Creates a fresh database and starts the backend binary on a free port. */
export async function startServer(opts: { registrationMode?: 'invite' | 'open' | 'closed' } = {}): Promise<ServerHandle> {
  const env = itEnv();
  const db = `it_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  psql('postgres', `create database ${db}`);
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'chat-it-data-'));
  const setupToken = `setup-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const origin = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  const handle: ServerHandle = {
    url: origin,
    origin,
    db,
    setupToken,
    sql: (q) => psql(db, q),
    async start() {
      child = spawn(env.serverBin!, [], {
        env: {
          PATH: process.env.PATH ?? '',
          ADDR: `127.0.0.1:${port}`,
          DATABASE_URL: `postgres://postgres:it@127.0.0.1:${env.pgPort}/${db}?sslmode=disable`,
          DATA_DIR: dataDir,
          INSECURE_COOKIES: 'true',
          ADMIN_SETUP_TOKEN: setupToken,
          REGISTRATION_MODE: opts.registrationMode ?? 'invite',
          LOG_LEVEL: 'warn',
          PUBLIC_URL: origin,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let errBuf = '';
      child.stderr!.on('data', (d: Buffer) => {
        errBuf = (errBuf + d.toString()).slice(-4000);
      });
      const c = child;
      await waitFor(
        'server /healthz',
        async () => {
          if (c.exitCode !== null) throw new Error(`server exited early: ${errBuf}`);
          try {
            return (await fetch(`${origin}/healthz`)).ok;
          } catch {
            return false;
          }
        },
        30_000,
        100,
      );
    },
    async kill() {
      const c = child;
      if (!c || c.exitCode !== null) return;
      const done = new Promise<void>((r) => c.once('exit', () => r()));
      c.kill('SIGKILL');
      await done;
    },
    async stop() {
      await handle.kill();
      rmSync(dataDir, { recursive: true, force: true });
      psql('postgres', `drop database if exists ${db} with (force)`);
    },
  };
  await handle.start();
  return handle;
}

/** A dead socket: what a browser gives you when the network is down. */
class DeadSocket implements WebSocketLike {
  readyState = 3;
  onopen = null;
  onmessage = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  onerror = null;
  constructor() {
    queueMicrotask(() => setTimeout(() => this.onclose?.({ code: 1006 }), 5));
  }
  send(): void {
    throw new Error('closed');
  }
  close(): void {}
}

/** Per-client network: cookie jar, Origin header, an "offline" switch, and control over live sockets. */
export class NodeNet {
  cookie = '';
  offline = false;
  readonly sockets = new Set<WebSocket>();
  /** Every inbound frame type (for assertions). */
  readonly inbound: { t: string; [k: string]: unknown }[] = [];
  /** Every outbound frame (parsed). */
  readonly outbound: { t: string; [k: string]: unknown }[] = [];
  wsOpened = 0;
  /** REST requests (method + path). */
  readonly requests: string[] = [];
  /** Shared event log (store commits are added by RecordingStore) for ordering assertions. */
  readonly timeline: string[] = [];

  constructor(private readonly origin: string) {}

  fetch: FetchLike = async (url, init) => {
    if (this.offline) throw new Error('offline');
    this.requests.push(`${init?.method ?? 'GET'} ${url.replace(this.origin, '')}`);
    const headers: Record<string, string> = { ...(init?.headers ?? {}), Origin: this.origin };
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(url, { method: init?.method, headers, body: init?.body, signal: init?.signal });
    for (const sc of res.headers.getSetCookie()) {
      const kv = sc.split(';')[0]!;
      if (kv.startsWith('sid=')) this.cookie = kv;
    }
    return { ok: res.ok, status: res.status, text: () => res.text() };
  };

  webSocket: WebSocketFactory = (url) => {
    if (this.offline) return new DeadSocket();
    const ws = new WebSocket(url, { headers: { Origin: this.origin, ...(this.cookie ? { Cookie: this.cookie } : {}) } });
    this.sockets.add(ws);
    this.wsOpened++;
    ws.on('close', () => this.sockets.delete(ws));
    const origSend = ws.send.bind(ws);
    (ws as unknown as { send: (d: string) => void }).send = (d: string) => {
      try {
        const f = JSON.parse(d) as { t: string; clientMsgId?: string; chatId?: string; deliveredSeq?: number };
        this.outbound.push(f);
        if (f.t === 'send') this.timeline.push(`send:${f.clientMsgId}`);
        if (f.t === 'ack') this.timeline.push(`ack:${f.chatId}:${f.deliveredSeq}`);
      } catch {
        /* ignore */
      }
      origSend(d);
    };
    ws.on('message', (d, isBinary) => {
      if (isBinary) return;
      try {
        this.inbound.push(JSON.parse(d.toString()) as { t: string });
      } catch {
        /* ignore */
      }
    });
    return ws as unknown as WebSocketLike;
  };

  /** Close every live socket without telling the engine (connection reset). */
  dropSockets(): void {
    for (const s of [...this.sockets]) s.terminate();
  }
  goOffline(): void {
    this.offline = true;
    this.dropSockets();
  }
  goOnline(): void {
    this.offline = false;
  }
}

export interface Client {
  name: string;
  engine: Engine;
  store: LocalStore;
  net: NodeNet;
  env: ManualEnv;
  events: { type: keyof EngineEvents; payload: unknown }[];
  /** Messages (stored + outbox) of a chat as the UI would load them. */
  messages(chatId: string, n?: number): Promise<MessageView[]>;
  texts(chatId: string): Promise<string[]>;
  chat(chatId: string): ChatSummary;
}

export interface ClientOptions {
  store?: LocalStore;
  net?: NodeNet;
  name?: string;
  engine?: Partial<EngineOptions>;
}

export async function makeClient(server: ServerHandle, o: ClientOptions = {}): Promise<Client> {
  const store = o.store ?? new MemoryStore();
  const net = o.net ?? new NodeNet(server.origin);
  const env = new ManualEnv();
  const engine = await Engine.create({
    store,
    baseUrl: server.url,
    origin: server.origin,
    fetch: net.fetch,
    webSocket: net.webSocket,
    env,
    locks: new MemoryLocks(),
    lockIterations: 1000,
    minIterations: 1000,
    storage: null,
    ackDebounceMs: 20,
    ...o.engine,
  });
  const events: Client['events'] = [];
  engine.subscribe((type, payload) => events.push({ type, payload }));
  const c: Client = {
    name: o.name ?? 'client',
    engine,
    store,
    net,
    env,
    events,
    async messages(chatId, n = 5000) {
      return (await engine.loadLatest(chatId, n)).messages;
    },
    async texts(chatId) {
      return (await c.messages(chatId)).filter((m) => m.kind === 'text' && m.state === 'ok').map((m) => (m.body as { text: string }).text);
    },
    chat(chatId) {
      const s = engine.getChat(chatId);
      if (!s) throw new Error('no such chat');
      return s;
    },
  };
  return c;
}

/** Statuses of the own text messages of a chat, in order. */
export async function ownStatuses(c: Client, chatId: string): Promise<string[]> {
  return (await c.messages(chatId)).filter((m) => m.outgoing && m.kind === 'text').map((m) => m.status!);
}

/** Admin registers with the setup token, creates a direct chat and an invite; B joins it. Both end up "verified". */
export async function pair(server: ServerHandle, a: Client, b: Client, kind: 'direct' | 'group' = 'direct', names?: { a: string; b: string }): Promise<string> {
  await a.engine.onboard({ setupToken: server.setupToken, displayName: names?.a ?? 'Alice' });
  await a.engine.start();
  const chatId = await a.engine.createChat(kind, kind === 'group' ? 'Team' : undefined);
  const inv = await a.engine.createInvite(chatId);
  await b.engine.onboard({ inviteCode: inv.code, displayName: names?.b ?? 'Bob' });
  await b.engine.start();
  await waitFor('both online', () => a.engine.connectionState === 'connected' && b.engine.connectionState === 'connected');
  return chatId;
}

/** MemoryStore wrapper that logs every committed apply() into a shared timeline. */
export class RecordingStore extends MemoryStore {
  constructor(private readonly log: string[]) {
    super();
  }
  override async apply(ops: StoreOp[]): Promise<void> {
    await super.apply(ops);
    this.log.push(
      'commit:' +
        ops
          .map((o) => {
            if (o.op === 'del') return `del-${o.table}:${o.key.join('/')}`;
            const v = o.value as unknown as Record<string, unknown>;
            const id = o.table === 'messages' ? `${v.chatId}:${v.seq}` : o.table === 'outbox' ? String(v.clientMsgId) : o.table === 'secrets' ? String(v.key) : o.table;
            return `put-${o.table}:${id}`;
          })
          .join(','),
    );
  }
}
