/// <reference types="node" />
/**
 * Vite plugin: after the main build, compiles src/sw/sw.ts as a classic IIFE to dist/sw.js (stable name, never hashed; the server
 * serves it with no-store) and injects the precache list (entry JS/CSS + static imports + manifest/icons) and a build id.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build, type Plugin, type ResolvedConfig } from 'vite';

/** Large optional payloads stay lazy (cached on first use): the WASM opus fallback decoder and the mermaid diagram library (ADR-017). */
const HEAVY = /opus|mermaid/i;

/** Lazy chunks, their CSS and the self-hosted fonts (woff2, ADR-014) join the precache. */
export const PRECACHE_LAZY = /\.(js|css|woff2)$/;

export const STATIC_PRECACHE = ['/manifest.webmanifest', '/icon.svg', '/icons/icon-192.png'];

interface ChunkLike {
  type: 'chunk';
  fileName: string;
  imports: string[];
  dynamicImports?: string[];
  moduleIds?: string[];
}

/**
 * Chunks that exist only for the mermaid library (ADR-017): it splits into dozens of generically named chunks (`dist-*`, `layout-*`...), so a
 * file-name test cannot find them. Heavy = everything reachable from a chunk that holds a mermaid module, minus everything the app reaches from index.html
 * without going through such a chunk (shared code stays precached).
 */
export function mermaidChunks(html: string, chunks: Record<string, ChunkLike>): Set<string> {
  const isRoot = (c: ChunkLike): boolean => (c.moduleIds ?? []).some((m) => /[\\/]node_modules[\\/](mermaid|@mermaid-js)[\\/]/.test(m));
  const roots = Object.keys(chunks).filter((k) => isRoot(chunks[k]!));
  const walk = (from: string[], stop: Set<string>): Set<string> => {
    const seen = new Set<string>();
    const go = (f: string): void => {
      if (seen.has(f) || stop.has(f) || !chunks[f]) return;
      seen.add(f);
      for (const i of [...chunks[f]!.imports, ...(chunks[f]!.dynamicImports ?? [])]) go(i);
    };
    from.forEach(go);
    return seen;
  };
  const rootSet = new Set(roots);
  const entries = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map((m) => m[1]!);
  // what the app itself reaches (the mermaid chunks import shared code back from the entry: that must not turn into "heavy")
  const app = walk(entries, rootSet);
  const heavy = walk(roots, app);
  return heavy;
}

/** Everything the first paint needs: index.html's references plus the static import closure of its scripts. */
export function collectPrecache(html: string, chunks: Record<string, ChunkLike>, extra: readonly string[], lazy: readonly string[] = [], heavy: ReadonlySet<string> = new Set()): string[] {
  const seen = new Set<string>();
  const add = (f: string): void => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const i of chunks[f]?.imports ?? []) add(i);
  };
  for (const m of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) add(m[1]!);
  // lazy screens are precached too (small): Settings, New chat, calls... must open offline on the first offline session
  for (const f of lazy) if (!HEAVY.test(f) && !heavy.has(f)) add(f);
  return ['/', ...[...seen].sort().map((f) => '/' + f), ...extra];
}

export function buildId(list: readonly string[], html: string): string {
  return createHash('sha256').update(list.join('\n')).update(html).digest('hex').slice(0, 12);
}

/**
 * Identity of the app code of this build: a hash of every non-test source file, index.html and public/. It is compiled into the app
 * (`__APP_BUILD__`) and into the worker, and published as /version.json; the page compares its own value with the server's to learn
 * that a newer build exists even when a cache in front of the server still hands out an old sw.js. Same sources, same id.
 */
/** OS / editor leftovers that differ between machines and must not change the id. */
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*|.*~|.*\.sw[po])$/;

export function appBuildId(root: string): string {
  const h = createHash('sha256');
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!JUNK.test(e.name) && !/\.test\.[tj]sx?$|\.test-util\.[tj]sx?$|\.mock\.[tj]sx?$/.test(e.name)) h.update(relative(root, p)).update(readFileSync(p));
    }
  };
  for (const d of ['src', 'public']) if (existsSync(join(root, d))) walk(join(root, d));
  // dependency-only and build-config-only deploys change the output too
  for (const f of ['index.html', 'package.json', 'package-lock.json', ...readdirSync(root).filter((n) => /^vite\.config\./.test(n)).sort()]) {
    if (existsSync(join(root, f))) h.update(f).update(readFileSync(join(root, f)));
  }
  return h.digest('hex').slice(0, 16); // 16 (not 12) hex: never mistaken for the worker's own 12-hex cache id
}

export function swPlugin(): Plugin {
  let cfg: ResolvedConfig;
  let list: string[] = [];
  let id = '';
  let app = '';
  const version = (process.env.APP_VERSION || 'dev').trim() || 'dev';
  return {
    name: 'chat-sw',
    apply: 'build',
    config(c) {
      app = appBuildId(resolve(c.root ?? process.cwd()));
      return { define: { __APP_BUILD__: JSON.stringify(app), __APP_VERSION__: JSON.stringify(version) } };
    },
    configResolved(c) {
      cfg = c;
    },
    generateBundle: {
      order: 'post',
      handler(_o, bundle) {
      const html = bundle['index.html'];
      const src = html && html.type === 'asset' ? String(html.source) : '';
      const chunks: Record<string, ChunkLike> = {};
      for (const [k, v] of Object.entries(bundle)) if (v.type === 'chunk') chunks[k] = { type: 'chunk', fileName: v.fileName, imports: v.imports, dynamicImports: v.dynamicImports, moduleIds: v.moduleIds };
      const extra = STATIC_PRECACHE.filter((p) => existsSync(join(cfg.publicDir, p)));
      if (!src) throw new Error('chat-sw: index.html missing from the bundle');
      const lazy = Object.keys(bundle).filter((k) => k.startsWith('assets/') && PRECACHE_LAZY.test(k));
      list = collectPrecache(src, chunks, extra, lazy, mermaidChunks(src, chunks));
      id = buildId(list, src);
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: app, version }) });
      },
    },
    async closeBundle() {
      if (!list.length) return;
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: { __PRECACHE__: JSON.stringify(list), __BUILD_ID__: JSON.stringify(id), __APP_BUILD__: JSON.stringify(app) },
        build: {
          outDir: resolve(cfg.root, cfg.build.outDir),
          emptyOutDir: false,
          target: cfg.build.target,
          minify: true,
          lib: { entry: resolve(cfg.root, 'src/sw/sw.ts'), formats: ['iife'], name: 'chatSw', fileName: () => 'sw.js' },
        },
      });
    },
  };
}
