/// <reference types="node" />
/**
 * Builds the SPA, embeds it into a COPY of the Go server (the repo's embed dir is not touched) and starts ONE throwaway
 * postgres:17-alpine container (random loopback port, tmpfs data, no volumes). Never touches chat_* volumes or other containers.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { encoding: 'utf8', cwd });

export default async function globalSetup(): Promise<() => void> {
  const web = resolve(import.meta.dirname, '..');
  const repo = resolve(web, '..');
  const tmp = mkdtempSync(join(tmpdir(), 'chat-e2e-'));
  const container = `chat-s4b-e2e-${process.pid}-${Date.now().toString(36)}`;
  let started = false;
  const cleanup = () => {
    if (started) run('docker', ['rm', '-f', '-v', container]);
    started = false;
    rmSync(tmp, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  try {
    if (!process.env.E2E_SKIP_BUILD || !existsSync(join(web, 'dist', 'index.html'))) {
      const b = run('npx', ['vite', 'build'], web);
      if (b.status !== 0) throw new Error(`vite build failed:\n${b.stdout}\n${b.stderr}`);
    }
    const backend = join(tmp, 'backend');
    cpSync(join(repo, 'backend'), backend, { recursive: true, filter: (s) => !s.includes('/.data') });
    const dist = join(backend, 'internal', 'webui', 'dist');
    for (const f of readdirSync(dist)) if (f !== '.gitkeep') rmSync(join(dist, f), { recursive: true, force: true });
    cpSync(join(web, 'dist'), dist, { recursive: true });
    const bin = join(tmp, 'server');
    const g = run('go', ['build', '-o', bin, './cmd/server'], backend);
    if (g.status !== 0) throw new Error(`go build failed:\n${g.stderr}`);

    const r = run('docker', ['run', '-d', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=e2e', '-p', '127.0.0.1::5432', 'postgres:17-alpine']);
    if (r.status !== 0) throw new Error(`docker run failed: ${r.stderr}`);
    started = true;
    let ok = false;
    for (let i = 0; i < 100 && !ok; i++) {
      ok = run('docker', ['exec', container, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-Atc', 'select 1']).stdout.trim() === '1';
      if (!ok) await new Promise((res) => setTimeout(res, 300));
    }
    if (!ok) throw new Error('postgres did not become ready');
    const port = run('docker', ['port', container, '5432/tcp']).stdout.trim().split('\n')[0]!.split(':').pop()!;
    process.env.E2E_PG_CONTAINER = container;
    process.env.E2E_PG_PORT = port;
    process.env.E2E_SERVER_BIN = bin;
  } catch (e) {
    cleanup();
    throw e;
  }
  return () => {
    process.removeListener('exit', cleanup);
    cleanup();
  };
}
