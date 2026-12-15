/// <reference types="node" />
/**
 * Builds the SPA, embeds it into a COPY of the Go server (the repo's embed dir is not touched) and starts ONE throwaway
 * postgres:17-alpine container (random loopback port, tmpfs data, no volumes). Never touches chat_* volumes or other containers.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { encoding: 'utf8', cwd });

/**
 * Inner-loop options (docs/TESTING.md "Fast loop for agents"); with none of them set the behaviour is exactly the old one.
 *  E2E_FAST=1   content-hash caches under node_modules/.cache/e2e: the vite build runs only if src/public/index.html/vite config/lockfile
 *               changed since the build that produced dist/ (so a stale dist can never pass silently); the Go binary (backend sources + dist)
 *               is rebuilt only if their hash changed.
 *  E2E_PG_URL   use this already-running Postgres (scripts/dev-pg.sh) instead of starting a container: postgres://user:pass@host:port/...
 *               Tests create and drop their own e2e_* databases there. E2E_PG_CONTAINER (optional) is the container for `docker exec psql`.
 */
function hashTree(h: ReturnType<typeof createHash>, root: string, keep: (rel: string) => boolean): void {
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.data') walk(join(dir, e.name), r);
      } else if (keep(r)) {
        h.update(r).update('\0').update(readFileSync(join(dir, e.name)));
      }
    }
  };
  if (existsSync(root)) walk(root, '');
}
const readStamp = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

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
    const fast = !!process.env.E2E_FAST;
    const cache = join(web, 'node_modules', '.cache', 'e2e');
    if (fast) mkdirSync(cache, { recursive: true });
    const distIndex = join(web, 'dist', 'index.html');
    const t0 = Date.now();
    let needVite = !process.env.E2E_SKIP_BUILD || !existsSync(distIndex);
    let webStamp = '';
    if (fast) {
      const h = createHash('sha256');
      for (const d of ['src', 'public']) hashTree(h, join(web, d), (r) => !/\.test\.tsx?$|\.itest\.ts$|\.test-util\.ts$/.test(r));
      for (const f of ['index.html', 'vite.config.ts', 'package-lock.json', 'tsconfig.json']) h.update(readStamp(join(web, f)));
      h.update(process.env.APP_VERSION ?? '');
      webStamp = h.digest('hex');
      const prev = readStamp(join(cache, 'web.stamp'));
      const distHash = existsSync(distIndex) ? createHash('sha256').update(readFileSync(distIndex)).digest('hex') : '';
      needVite = !(existsSync(distIndex) && prev === `${webStamp}:${distHash}`);
    }
    if (needVite) {
      const b = run('npx', ['vite', 'build'], web);
      if (b.status !== 0) throw new Error(`vite build failed:\n${b.stdout}\n${b.stderr}`);
      if (fast) writeFileSync(join(cache, 'web.stamp'), `${webStamp}:${createHash('sha256').update(readFileSync(distIndex)).digest('hex')}`);
    }
    if (fast) console.log(`[e2e] vite build ${needVite ? 'RAN' : 'skipped (dist up to date)'}`);
    let cachedBin = '';
    let binStamp = '';
    if (fast) {
      const h = createHash('sha256');
      hashTree(h, join(repo, 'backend'), (r) => /\.(go|sql|mod|sum)$/.test(r) && !r.startsWith('internal/webui/dist/') && !r.endsWith('_test.go'));
      hashTree(h, join(web, 'dist'), () => true);
      h.update(run('go', ['version']).stdout);
      binStamp = h.digest('hex');
      cachedBin = join(cache, 'server');
      if (existsSync(cachedBin) && readStamp(join(cache, 'server.stamp')) === binStamp) {
        console.log('[e2e] go build skipped (binary up to date)');
        process.env.E2E_SERVER_BIN = cachedBin;
      } else {
        cachedBin = '';
      }
    }
    const backend = join(tmp, 'backend');
    let bin = cachedBin;
    if (!bin) {
      cpSync(join(repo, 'backend'), backend, { recursive: true, filter: (s) => !s.includes('/.data') });
      const dist = join(backend, 'internal', 'webui', 'dist');
      for (const f of readdirSync(dist)) if (f !== '.gitkeep') rmSync(join(dist, f), { recursive: true, force: true });
      cpSync(join(web, 'dist'), dist, { recursive: true });
      bin = join(tmp, 'server');
      const g = run('go', ['build', '-o', bin, './cmd/server'], backend);
      if (g.status !== 0) throw new Error(`go build failed:\n${g.stderr}`);
      if (fast) {
        const tmpBin = join(cache, `server.${process.pid}`);
        cpSync(bin, tmpBin);
        renameSync(tmpBin, join(cache, 'server'));
        writeFileSync(join(cache, 'server.stamp'), binStamp);
        bin = join(cache, 'server');
        console.log('[e2e] go build RAN');
      }
    }
    if (fast) console.log(`[e2e] build phase ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    process.env.E2E_SERVER_BIN = bin;

    if (process.env.E2E_PG_URL) {
      const u = new URL(process.env.E2E_PG_URL);
      process.env.E2E_PG_PORT = u.port || '5432';
      process.env.E2E_PG_HOST = u.hostname;
      process.env.E2E_PG_USER = decodeURIComponent(u.username || 'postgres');
      process.env.E2E_PG_PASSWORD = decodeURIComponent(u.password);
      return () => {
        process.removeListener('exit', cleanup);
        cleanup();
      };
    }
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
  } catch (e) {
    cleanup();
    throw e;
  }
  return () => {
    process.removeListener('exit', cleanup);
    cleanup();
  };
}
