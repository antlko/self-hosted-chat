/// <reference types="node" />
/**
 * Builds the Go server and starts ONE throwaway Postgres container (random host port, tmpfs data dir, no volumes).
 * Each test file then creates its own database. If docker or go is missing the suite is skipped with a clear message.
 * Never touches chat_* volumes or any pre-existing container.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export interface ItEnv {
  skip?: string;
  container?: string;
  pgPort?: number;
  serverBin?: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    itEnv: ItEnv;
  }
}

const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { encoding: 'utf8', cwd });

export default async function setup(project: TestProject): Promise<() => void> {
  const skip = (reason: string): (() => void) => {
    console.warn(`\n[integration] SKIPPED: ${reason}\n`);
    project.provide('itEnv', { skip: reason });
    return () => undefined;
  };
  if (run('go', ['version']).status !== 0) return skip('`go` not found on PATH (needed to build backend/cmd/server)');
  if (run('docker', ['version', '--format', '{{.Server.Version}}']).status !== 0) return skip('docker daemon not reachable (needed for the throwaway Postgres)');

  const tmp = mkdtempSync(join(tmpdir(), 'chat-it-'));
  const serverBin = join(tmp, 'server');
  const backend = new URL('../../../../backend/', import.meta.url).pathname;
  const build = run('go', ['build', '-o', serverBin, './cmd/server'], backend);
  if (build.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`go build failed:\n${build.stderr}`);
  }

  const container = `chat-s4a-it-${process.pid}-${Date.now().toString(36)}`;
  const started = run('docker', ['run', '-d', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=it', '-p', '127.0.0.1::5432', 'postgres:17-alpine']);
  if (started.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    return skip(`could not start postgres:17-alpine (${started.stderr.trim().split('\n').pop()})`);
  }
  const cleanup = () => {
    run('docker', ['rm', '-f', '-v', container]);
    rmSync(tmp, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = run('docker', ['exec', container, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1']).status === 0;
      if (!ready) await new Promise((r) => setTimeout(r, 300));
    }
    if (!ready) throw new Error('postgres did not become ready');
    // pg_isready can pass during initdb's temporary server; confirm with a real query on the final server
    for (let i = 0; i < 50; i++) {
      if (run('docker', ['exec', container, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-Atc', 'select 1']).stdout.trim() === '1') break;
      await new Promise((r) => setTimeout(r, 300));
    }
    const port = run('docker', ['port', container, '5432/tcp']).stdout.trim().split('\n')[0]!.split(':').pop()!;
    project.provide('itEnv', { container, pgPort: Number(port), serverBin });
  } catch (e) {
    cleanup();
    throw e;
  }
  return () => {
    process.removeListener('exit', cleanup);
    cleanup();
  };
}
