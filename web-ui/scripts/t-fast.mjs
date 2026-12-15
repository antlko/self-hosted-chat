// `npm run t:fast`: the inner-loop check for the files that changed (git diff vs HEAD + untracked), run from web-ui/.
//   1. vitest related <changed src files>   (perf/bench suites excluded; no changes => nothing to run)
//   2. eslint <changed ts/tsx/js files>
//   3. tsc --noEmit -p tsconfig.fast.json   (incremental, cache in node_modules/.cache)
// `npm run t:fast -- --all` also runs every unit test except perf/bench. `npm run t:file -- <test file...>` runs given test files only.
// It does NOT replace the gates (full vitest, lint, build, integration, e2e matrix): see docs/TESTING.md.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const git = (...a) => spawnSync('git', a, { cwd: web, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const changed = [...new Set([...git('diff', '--name-only', '--relative', 'HEAD', '--', '.'), ...git('ls-files', '-o', '--exclude-standard')])]
  .filter((f) => existsSync(resolve(web, f)));
const code = changed.filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.startsWith('dist/') && !f.startsWith('spike/'));
const srcChanged = code.filter((f) => f.startsWith('src/'));
const all = process.argv.includes('--all');
const noPerf = ['--exclude', '**/*perf*', '--exclude', '**/*bench*', '--exclude', '**/*.itest.ts'];

const steps = [];
const step = (name, cmd, args) => {
  const t = Date.now();
  const r = spawnSync(cmd, args, { cwd: web, stdio: 'inherit' });
  steps.push({ name, ok: r.status === 0, s: ((Date.now() - t) / 1000).toFixed(1) });
};

console.log(`t:fast: ${changed.length} changed files (${srcChanged.length} under src/)`);
if (all) step('vitest (all, no perf/bench)', 'npx', ['vitest', 'run', '--reporter=dot', ...noPerf]);
else if (srcChanged.length) step('vitest related', 'npx', ['vitest', 'related', '--run', '--reporter=dot', ...noPerf, ...srcChanged]);
else steps.push({ name: 'vitest related', ok: true, s: '0.0', note: 'no changed src files' });
if (code.length) step('eslint (changed)', 'npx', ['eslint', ...code]);
else steps.push({ name: 'eslint', ok: true, s: '0.0', note: 'nothing to lint' });
step('tsc incremental', 'npx', ['tsc', '--noEmit', '-p', 'tsconfig.fast.json']);

console.log('\nt:fast summary');
for (const s of steps) console.log(`  ${s.ok ? 'PASSED' : 'FAILED'}  ${s.s.padStart(6)}s  ${s.name}${s.note ? ` (${s.note})` : ''}`);
process.exit(steps.every((s) => s.ok) ? 0 : 1);
