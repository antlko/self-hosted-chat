/// <reference types="node" />
/**
 * Calls e2e setup: builds the SPA into a temp dir, embeds it into a COPY of the Go server, starts a throwaway postgres and a
 * throwaway coturn (the real deploy/coturn-entrypoint.sh + turnserver.conf.tmpl, TLS off, small relay range, test-only secret,
 * loopback-mapped ports). Removes both containers at the end. Never touches chat_* volumes or other containers.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { encoding: 'utf8', cwd });
const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on('error', rej);
  });

export default async function globalSetup(): Promise<() => void> {
  const web = resolve(import.meta.dirname, '..');
  const repo = resolve(web, '..');
  const tmp = mkdtempSync(join(tmpdir(), 'chat-calls-e2e-'));
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  const pg = `chat-s7-e2e-pg-${suffix}`;
  const turn = `chat-s7-e2e-turn-${suffix}`;
  const started: string[] = [];
  const cleanup = () => {
    for (const c of started.splice(0)) run('docker', ['rm', '-f', '-v', c]);
    rmSync(tmp, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  try {
    const dist = join(tmp, 'dist');
    const b = run('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir'], web);
    if (b.status !== 0) throw new Error(`vite build failed:\n${b.stdout}\n${b.stderr}`);
    const backend = join(tmp, 'backend');
    cpSync(join(repo, 'backend'), backend, { recursive: true, filter: (s) => !s.includes('/.data') });
    const embed = join(backend, 'internal', 'webui', 'dist');
    for (const f of readdirSync(embed)) if (f !== '.gitkeep') rmSync(join(embed, f), { recursive: true, force: true });
    cpSync(dist, embed, { recursive: true });
    const bin = join(tmp, 'server');
    const g = run('go', ['build', '-o', bin, './cmd/server'], backend);
    if (g.status !== 0) throw new Error(`go build failed:\n${g.stderr}`);

    const r = run('docker', ['run', '-d', '--rm', '--name', pg, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=e2e', '-p', '127.0.0.1::5432', 'postgres:17-alpine']);
    if (r.status !== 0) throw new Error(`docker run postgres failed: ${r.stderr}`);
    started.push(pg);

    // coturn: same host port for udp and tcp; relay range inside the container only (relay-to-relay hairpin never leaves it)
    const image = /image: (coturn\/coturn:\S+)/.exec(run('cat', [join(repo, 'docker-compose.yml')]).stdout)![1]!;
    const tport = await freePort();
    // TURNS: a throwaway local CA signs a server certificate for 127.0.0.1/localhost. The relay listens on a NON-443 TLS port
    // (the same number inside the container and on the loopback mapping, so the cert/URL port is real). The CA file is exported for
    // the openssl chain check below; browsers cannot trust it (system roots), so the calls config passes ignore-certificate-errors.
    const certs = join(tmp, 'certs');
    mkdirSync(certs);
    const ssl = (args: string[]) => {
      const r = run('openssl', args, certs);
      if (r.status !== 0) throw new Error(`openssl ${args[0]} failed: ${r.stderr}`);
    };
    ssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=chat-e2e throwaway CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    ssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'privkey.pem', '-out', 'server.csr', '-subj', '/CN=localhost']);
    writeFileSync(join(certs, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
    ssl(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'fullchain.pem', '-days', '2', '-extfile', 'ext.cnf']);
    chmodSync(join(certs, 'privkey.pem'), 0o644);
    const tlsPort = await freePort();
    const secret = `e2e-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
    const t = run('docker', [
      'run', '-d', '--rm', '--name', turn, '--user', 'root', '--entrypoint', '/bin/sh',
      '-p', `127.0.0.1:${tport}:3478/udp`, '-p', `127.0.0.1:${tport}:3478/tcp`, '-p', `127.0.0.1:${tlsPort}:${tlsPort}/tcp`,
      '-v', `${certs}:/certs:ro`, '-e', `TURN_TLS_PORT=${tlsPort}`,
      '-v', `${join(repo, 'deploy', 'coturn-entrypoint.sh')}:/e.sh:ro`, '-v', `${join(repo, 'deploy', 'turnserver.conf.tmpl')}:/t:ro`,
      '-e', `TURN_SECRET=${secret}`, '-e', 'DOMAIN=localhost', '-e', 'TURN_TEMPLATE=/t',
      '-e', 'TURN_MIN_PORT=49160', '-e', 'TURN_MAX_PORT=49359', // the compose default size (200 ports)
      // both callers are relayed by this server, whose address is a private Docker address: allow exactly that one address (the operator knob)
      '-e', 'TURN_ALLOW_SELF_IP=true', image, '/e.sh',
    ]);
    if (t.status !== 0) throw new Error(`docker run coturn failed: ${t.stderr}`);
    started.push(turn);

    let ok = false;
    for (let i = 0; i < 100 && !ok; i++) {
      ok = run('docker', ['exec', pg, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-Atc', 'select 1']).stdout.trim() === '1';
      if (!ok) await new Promise((res) => setTimeout(res, 300));
    }
    if (!ok) throw new Error('postgres did not become ready');
    await new Promise((res) => setTimeout(res, 1500));
    if (run('docker', ['inspect', '-f', '{{.State.Running}}', turn]).stdout.trim() !== 'true') throw new Error(`coturn is not running:\n${run('docker', ['logs', turn]).stdout}${run('docker', ['logs', turn]).stderr}`);
    process.env.E2E_PG_CONTAINER = pg;
    process.env.E2E_PG_PORT = run('docker', ['port', pg, '5432/tcp']).stdout.trim().split('\n')[0]!.split(':').pop()!;
    process.env.E2E_SERVER_BIN = bin;
    process.env.E2E_TURN_PORT = String(tport);
    process.env.E2E_TURN_TLS_PORT = String(tlsPort);
    // the server really speaks TLS on that port with a chain that verifies against the throwaway CA (host name and IP)
    for (const [flag, host] of [['-verify_ip', '127.0.0.1'], ['-verify_hostname', 'localhost']] as const) {
      const v = spawnSync('openssl', ['s_client', '-connect', `127.0.0.1:${tlsPort}`, '-CAfile', join(certs, 'ca.pem'), '-verify_return_error', flag, host], { input: '', encoding: 'utf8', timeout: 15_000 });
      if (!/Verify return code: 0 \(ok\)/.test(v.stdout)) throw new Error(`TURNS certificate chain does not verify (${host}):\n${v.stdout.slice(-800)}${v.stderr.slice(-400)}`);
    }
    process.env.E2E_TURN_SECRET = secret;
    process.env.E2E_TURN_CONTAINER = turn;
  } catch (e) {
    cleanup();
    throw e;
  }
  return () => {
    process.removeListener('exit', cleanup);
    cleanup();
  };
}
