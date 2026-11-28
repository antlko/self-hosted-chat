import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { MessageView } from '../../engine';

type P = { msg: MessageView };
const loaded = new Map<string, ComponentType<P>>();

/** Bubble content that loads its chunk on first use; `Fallback` reserves the final box so nothing jumps when the chunk arrives. */
export function lazyBubble(key: string, load: () => Promise<ComponentType<P>>, Fallback?: ComponentType<P>): ComponentType<P> {
  return function LazyShell({ msg }: P) {
    const [C, setC] = useState<ComponentType<P> | undefined>(() => loaded.get(key));
    useEffect(() => {
      if (C) return;
      let live = true;
      void load().then((c) => {
        loaded.set(key, c);
        if (live) setC(() => c);
      });
      return () => {
        live = false;
      };
    }, []);
    if (C) return <C msg={msg} />;
    return Fallback ? <Fallback msg={msg} /> : null;
  };
}
