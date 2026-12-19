/**
 * Mermaid -> SVG blob URL (ADR-017). mermaid is a lazy chunk (never in the initial bundle, never precached). The SVG is shown through
 * an image element with a blob: address: an SVG used as an image runs no script and loads nothing, and the CSP needs no relaxing (img-src has blob:).
 */
export const MAX_SRC = 4096;

type Mermaid = { initialize(c: object): void; render(id: string, src: string): Promise<{ svg: string }> };
let lib: Promise<Mermaid> | null = null;
export const loadMermaid = (): Promise<Mermaid> => (lib ??= import('mermaid').then((m) => m.default as unknown as Mermaid).catch((e) => ((lib = null), Promise.reject(e))));

let chain: Promise<unknown> = Promise.resolve();
let seq = 0;
const cache = new Map<string, { svg: string; w: number; h: number }>();

export const clearDiagramCache = (): void => cache.clear();

export type Drawn = { url: string; w: number; h: number };

/** Draws one diagram; renders run one at a time (mermaid keeps global state). Rejects with the library's error. */
export function drawDiagram(src: string, dark: boolean): Promise<Drawn> {
  const run = async (): Promise<Drawn> => {
    const key = `${dark ? 'd' : 'l'}\n${src}`;
    let hit = cache.get(key);
    if (hit) {
      cache.delete(key);
    } else {
      const m = await loadMermaid();
      m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: 'sans-serif' });
      const id = `mmd${++seq}`;
      try {
        const { svg } = await m.render(id, src);
        const vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
        hit = { svg, w: vb ? Math.ceil(Number(vb[1])) : 600, h: vb ? Math.ceil(Number(vb[2])) : 300 };
      } finally {
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
      }
    }
    cache.set(key, hit);
    if (cache.size > 20) cache.delete(cache.keys().next().value as string);
    return { url: URL.createObjectURL(new Blob([hit.svg], { type: 'image/svg+xml' })), w: hit.w, h: hit.h };
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}
