import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { loadedModule, prefetch } from './motion';

/**
 * Minimal code-splitting without preact/compat. `load` MUST be a stable (module-level) function: the chunk cache, and ui/motion.ts
 * `prefetch`, key on its identity. A chunk that is already loaded (prefetched when idle, or opened before) renders in the SAME frame;
 * otherwise nothing is rendered until it arrives (a few ms on a warm cache).
 */
export function Lazy<P extends object, M>({ load, pick, ...props }: { load: () => Promise<M>; pick: (m: M) => ComponentType<P> } & P) {
  const [C, setC] = useState<ComponentType<P> | null>(() => {
    const m = loadedModule(load);
    return m === undefined ? null : pick(m);
  });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (C) return;
    let live = true;
    void prefetch(load).then((m) => {
      if (!live) return;
      if (m === undefined) setFailed(true);
      else setC(() => pick(m));
    });
    return () => {
      live = false;
    };
  }, []);
  if (failed) return <p class="muted center pad">!</p>;
  if (!C) return null;
  return <C {...(props as unknown as P)} />;
}
