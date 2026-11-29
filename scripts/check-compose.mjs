// Structural invariants of docker-compose.yml (input: `docker compose config --format json`). Used by CI and by hand:
//   docker compose config --format json | node scripts/check-compose.mjs
import { readFileSync } from 'node:fs';

const c = JSON.parse(readFileSync(process.argv[2] ?? 0, 'utf8'));
const errors = [];
const need = (ok, msg) => ok || errors.push(msg);

// input: `docker compose --profile '*' config --format json` (every entry point visible)
const { app, postgres, caddy, cloudflared, coturn } = c.services;
need(app && postgres && caddy && cloudflared, 'services app, postgres, caddy and cloudflared must exist');
need(caddy?.profiles?.includes('caddy') && !caddy.profiles.includes('cloudflare'), 'caddy must sit behind the compose profile `caddy` only');
need(cloudflared?.profiles?.includes('cloudflare'), 'cloudflared must sit behind the compose profile `cloudflare`');
need(!app.depends_on?.caddy && !app.depends_on?.cloudflared, 'app must not depend on an entry point');
need(!cloudflared?.ports, 'cloudflared must not publish ports');
need(/^cloudflare\/cloudflared:\d{4}\.\d+\.\d+$/.test(cloudflared?.image ?? ''), 'cloudflared image must be pinned to a version tag (YYYY.M.P)');
need(/tunnel\s+--no-autoupdate\s+run/.test(Array.isArray(cloudflared?.command) ? cloudflared.command.join(' ') : String(cloudflared?.command)), 'cloudflared command must be: tunnel --no-autoupdate run');
need('TUNNEL_TOKEN' in (cloudflared?.environment ?? {}), 'cloudflared needs TUNNEL_TOKEN from CLOUDFLARE_TUNNEL_TOKEN');
need(coturn?.profiles?.includes('calls'), 'coturn must sit behind the compose profile `calls`');
need(!postgres.ports, 'postgres must not publish ports');
need(!app.ports, 'app must not publish ports by default (Caddy is the only entry point)');
need(/^ghcr\.io\/[a-z0-9-]+\/[a-z0-9-]+:/.test(app.image ?? ''), 'app image must be a tagged ghcr.io reference');
need(postgres.image !== app.image, 'postgres must be its own container');
need(/^postgres:\d+/.test(postgres.image ?? ''), 'postgres image must pin a major version');
need(postgres.healthcheck && app.depends_on?.postgres?.condition === 'service_healthy', 'app must wait for a healthy postgres');
const pgData = (postgres.volumes ?? []).find((v) => v.target === '/var/lib/postgresql/data');
need(pgData && pgData.type === 'volume' && pgData.source === 'chat_pgdata', 'postgres data must live in the named volume chat_pgdata');
const media = (app.volumes ?? []).find((v) => v.target === '/data');
need(media && media.type === 'volume' && media.source === 'chat_media', 'app /data must be the named volume chat_media');
for (const [key, v] of Object.entries(c.volumes ?? {})) need(typeof v?.name === 'string' && v.name.length > 0, `volume ${key} needs an explicit name`);
for (const [name, s] of Object.entries(c.services)) need(!JSON.stringify(s).includes('/var/run/docker.sock'), `${name} must not mount the docker socket`);

// docker-compose.turn.yml (coturn only, for people with their own compose file) must stay in step with the `calls` service above
const turnFile = readFileSync(new URL('../docker-compose.turn.yml', import.meta.url), 'utf8');
need(/^services:\n  coturn:\n/m.test(turnFile) && (turnFile.match(/^  [a-z][a-z0-9_-]*:\s*$/gm) ?? []).length === 1, 'docker-compose.turn.yml must define exactly one service: coturn');
need(coturn && turnFile.includes(`image: ${coturn.image}`), 'docker-compose.turn.yml must use the same pinned coturn image as docker-compose.yml');
need(/network_mode: host/.test(turnFile) && !/caddy_data|^volumes:|profiles:/m.test(turnFile), 'docker-compose.turn.yml: host network, no caddy_data, no named volumes, no profiles');
for (const k of Object.keys(coturn?.environment ?? {})) need(new RegExp(`^      ${k}:`, 'm').test(turnFile), `docker-compose.turn.yml is missing the coturn variable ${k}`);

if (errors.length) {
  for (const e of errors) console.error('FAIL: ' + e);
  process.exit(1);
}
console.log('compose invariants ok');
