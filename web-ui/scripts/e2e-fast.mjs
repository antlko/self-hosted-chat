// `npm run e2e:fast -- e2e/<spec> [playwright args]`: the inner-loop browser run (docs/TESTING.md "Fast loop for agents").
// Chromium only (unless you pass --project), E2E_NO_PERF=1, content-hash build caches (E2E_FAST=1), the long-lived dev Postgres
// (scripts/dev-pg.sh, port 54329, never chat_*), 4 workers. The full matrix (webkit, phones) stays the pre-push gate.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const pg = spawnSync(resolve(web, '..', 'scripts', 'dev-pg.sh'), ['start'], { encoding: 'utf8' });
if (pg.status !== 0) {
  console.error(`e2e:fast: could not start the dev Postgres (docker running?)\n${pg.stderr}`);
  process.exit(1);
}
const args = process.argv.slice(2);
const has = (p) => args.some((a) => a === p || a.startsWith(`${p}=`));
if (!has('--project')) args.push('--project=chromium');
if (!has('--workers')) args.push('--workers=4');
const r = spawnSync('npx', ['playwright', 'test', ...args], {
  cwd: web,
  stdio: 'inherit',
  env: { ...process.env, E2E_FAST: '1', E2E_NO_PERF: '1', E2E_PG_URL: pg.stdout.trim() },
});
process.exit(r.status ?? 1);
