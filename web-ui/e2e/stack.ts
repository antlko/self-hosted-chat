/// <reference types="node" />
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

/** With E2E_PG_URL (a reused Postgres, see globalSetup.ts) a host `psql` is used when installed (no docker exec round trip); else docker exec. */
let hostPsql: boolean | undefined;
const canHostPsql = (): boolean => (hostPsql ??= !!process.env.E2E_PG_URL && spawnSync('psql', ['--version']).status === 0);

export function psql(db: string, query: string): string {
  const r = canHostPsql()
    ? spawnSync('psql', ['-h', process.env.E2E_PG_HOST!, '-p', process.env.E2E_PG_PORT!, '-U', process.env.E2E_PG_USER!, '-d', db, '-At', '-c', query], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.E2E_PG_PASSWORD } })
    : spawnSync('docker', ['exec', process.env.E2E_PG_CONTAINER ?? 'chat-devtest-pg', 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-d', db, '-At', '-c', query], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}

export interface Stack {
  url: string;
  db: string;
  setupToken: string;
  sql(q: string): string;
  /** Hard-kill and start again on the same port/database. */
  restart(): Promise<void>;
  /** Hard-kill, throw the database away and start a brand-new server (EMPTY database, NEW setup token) on the same origin: "I deleted the volume". */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

export async function startStack(opts: { registrationMode?: 'invite' | 'open' | 'closed'; env?: Record<string, string> } = {}): Promise<Stack> {
  const db = `e2e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  psql('postgres', `create database ${db}`);
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'chat-e2e-data-'));
  const newToken = () => `setup-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  let setupToken = newToken();
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  const begin = async () => {
    child = spawn(process.env.E2E_SERVER_BIN!, [], {
      env: {
        PATH: process.env.PATH ?? '',
        ADDR: `127.0.0.1:${port}`,
        DATABASE_URL: `postgres://${process.env.E2E_PG_USER ?? 'postgres'}:${process.env.E2E_PG_PASSWORD ?? 'e2e'}@${process.env.E2E_PG_HOST ?? '127.0.0.1'}:${process.env.E2E_PG_PORT}/${db}?sslmode=disable`,
        DATA_DIR: dataDir,
        INSECURE_COOKIES: 'true',
        ADMIN_SETUP_TOKEN: setupToken,
        REGISTRATION_MODE: opts.registrationMode ?? 'invite',
        LOG_LEVEL: 'warn',
        PUBLIC_URL: url,
        ...opts.env,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    child.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-3000)));
    const c = child;
    for (let i = 0; i < 300; i++) {
      if (c.exitCode !== null) throw new Error(`server exited: ${err}`);
      try {
        if ((await fetch(`${url}/healthz`)).ok) return;
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start');
  };
  const kill = async () => {
    const c = child;
    if (!c || c.exitCode !== null) return;
    const done = new Promise<void>((r) => c.once('exit', () => r()));
    c.kill('SIGKILL');
    await done;
  };
  await begin();
  const stack: Stack = {
    url,
    db,
    setupToken,
    sql: (q) => psql(db, q),
    async restart() {
      await kill();
      await begin();
    },
    async reset() {
      await kill();
      psql('postgres', `drop database if exists ${db} with (force)`);
      psql('postgres', `create database ${db}`);
      setupToken = newToken();
      stack.setupToken = setupToken;
      await begin();
    },
    async stop() {
      await kill();
      rmSync(dataDir, { recursive: true, force: true });
      try {
        psql('postgres', `drop database if exists ${db} with (force)`);
      } catch {
        /* container may already be gone */
      }
    },
  };
  return stack;
}
