/// <reference types="node" />
/**
 * Vite plugin: after the main build, compiles src/sw/sw.ts as a classic IIFE to dist/sw.js (stable name, never hashed; the server
 * serves it with no-cache) and injects the precache list (entry JS/CSS + static imports + manifest/icons) and a build id.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, type Plugin, type ResolvedConfig } from 'vite';

/** Large optional payloads stay lazy (cached on first use): the WASM opus fallback decoder. */
const HEAVY = /opus/i;

export const STATIC_PRECACHE = ['/manifest.webmanifest', '/icon.svg', '/icons/icon-192.png'];

interface ChunkLike {
  type: 'chunk';
  fileName: string;
  imports: string[];
}

/** Everything the first paint needs: index.html's references plus the static import closure of its scripts. */
export function collectPrecache(html: string, chunks: Record<string, ChunkLike>, extra: readonly string[], lazy: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const add = (f: string): void => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const i of chunks[f]?.imports ?? []) add(i);
  };
  for (const m of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) add(m[1]!);
  // lazy screens are precached too (small): Settings, New chat, calls... must open offline on the first offline session
  for (const f of lazy) if (!HEAVY.test(f)) add(f);
  return ['/', ...[...seen].sort().map((f) => '/' + f), ...extra];
}

export function buildId(list: readonly string[], html: string): string {
  return createHash('sha256').update(list.join('\n')).update(html).digest('hex').slice(0, 12);
}

export function swPlugin(): Plugin {
  let cfg: ResolvedConfig;
  let list: string[] = [];
  let id = '';
  return {
    name: 'chat-sw',
    apply: 'build',
    configResolved(c) {
      cfg = c;
    },
    generateBundle: {
      order: 'post',
      handler(_o, bundle) {
      const html = bundle['index.html'];
      const src = html && html.type === 'asset' ? String(html.source) : '';
      const chunks: Record<string, ChunkLike> = {};
      for (const [k, v] of Object.entries(bundle)) if (v.type === 'chunk') chunks[k] = { type: 'chunk', fileName: v.fileName, imports: v.imports };
      const extra = STATIC_PRECACHE.filter((p) => existsSync(join(cfg.publicDir, p)));
      if (!src) throw new Error('chat-sw: index.html missing from the bundle');
      const lazy = Object.keys(bundle).filter((k) => k.startsWith('assets/') && /\.(js|css)$/.test(k));
      list = collectPrecache(src, chunks, extra, lazy);
      id = buildId(list, src);
      },
    },
    async closeBundle() {
      if (!list.length) return;
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: { __PRECACHE__: JSON.stringify(list), __BUILD_ID__: JSON.stringify(id) },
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
