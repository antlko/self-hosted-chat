/// <reference types="node" />
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { psql, type Stack } from './stack';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

/** Like e2e/stack.ts, plus TURN_SECRET/TURN_URLS for the coturn container started by calls.globalSetup.ts. */
export async function startCallStack(transport: 'udp' | 'tcp' | 'tls' | 'all' | 'dead' | 'stun' | 'ladder', extraEnv: Record<string, string> = {}): Promise<Stack> {
  const deadPort = transport === 'dead' || transport === 'ladder' ? await freePort() : 0; // nothing listens there (Firefox refuses blocked ports such as 9)
  const db = `e2e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  psql('postgres', `create database ${db}`);
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'chat-e2e-data-'));
  const setupToken = `setup-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const url = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.env.E2E_SERVER_BIN!, [], {
    env: {
      PATH: process.env.PATH ?? '',
      ADDR: `127.0.0.1:${port}`,
      DATABASE_URL: `postgres://postgres:e2e@127.0.0.1:${process.env.E2E_PG_PORT}/${db}?sslmode=disable`,
      DATA_DIR: dataDir,
      INSECURE_COOKIES: 'true',
      ADMIN_SETUP_TOKEN: setupToken,
      REGISTRATION_MODE: 'invite',
      LOG_LEVEL: 'warn',
      PUBLIC_URL: url,
      ...extraEnv,
      // 'stun' = calls without TURN: NO TURN_SECRET, only STUN_URLS pointing at a port nothing answers on (no reflexive candidates
      // can ever appear, so the call must connect through host candidates)
      ...(transport === 'stun' ? { STUN_URLS: 'stun:127.0.0.1:9' } : { TURN_SECRET: process.env.E2E_TURN_SECRET! }),
      // 'tls' = TURNS on a non-443 port; the ONLY url is turns:, so a relay candidate can only have come through TLS
      // 'all' = the three URLs of the compose default (turns + turn udp + turn tcp), as one iceServers entry
      ...(transport === 'stun' ? {} : { TURN_URLS: transport === 'dead' ? `turn:127.0.0.1:${deadPort}?transport=udp` /* nothing listens: coturn unreachable */ : transport === 'ladder' ? `turn:127.0.0.1:${deadPort}?transport=udp,turns:127.0.0.1:${process.env.E2E_TURN_TLS_PORT}?transport=tcp` /* UDP is a dead port, only TLS works */ : transport === 'all' ? [`turns:127.0.0.1:${process.env.E2E_TURN_TLS_PORT}?transport=tcp`, `turn:127.0.0.1:${process.env.E2E_TURN_PORT}?transport=udp`, `turn:127.0.0.1:${process.env.E2E_TURN_PORT}?transport=tcp`].join(',') : transport === 'tls' ? `turns:127.0.0.1:${process.env.E2E_TURN_TLS_PORT}?transport=tcp` : `turn:127.0.0.1:${process.env.E2E_TURN_PORT}?transport=${transport}` }),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-3000)));
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error(`server exited: ${err}`);
    try {
      if ((await fetch(`${url}/healthz`)).ok) break;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    url,
    db,
    setupToken,
    sql: (q) => psql(db, q),
    async restart() {
      throw new Error('not supported');
    },
    async reset() {
      throw new Error('not supported');
    },
    async stop() {
      const done = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill('SIGKILL');
      await done;
      rmSync(dataDir, { recursive: true, force: true });
      try {
        psql('postgres', `drop database if exists ${db} with (force)`);
      } catch {
        /* container gone */
      }
    },
  };
}
