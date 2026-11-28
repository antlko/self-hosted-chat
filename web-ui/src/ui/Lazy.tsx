import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';

const cache = new Map<() => Promise<unknown>, unknown>();

/** Minimal code-splitting without preact/compat: renders nothing until the chunk arrived (a few ms on a warm cache). */
export function Lazy<P extends object, M>({ load, pick, ...props }: { load: () => Promise<M>; pick: (m: M) => ComponentType<P> } & P) {
  const [C, setC] = useState<ComponentType<P> | null>(() => (cache.get(load) as ComponentType<P> | undefined) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (C) return;
    let live = true;
    load().then(
      (m) => {
        const c = pick(m);
        cache.set(load, c);
        if (live) setC(() => c);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  if (failed) return <p class="muted center pad">!</p>;
  if (!C) return null;
  return <C {...(props as unknown as P)} />;
}
