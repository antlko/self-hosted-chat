import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';

/**
 * Ordered registry of UI extension points. Feature stages call `register(id, order, Component)` at import time (or lazily) and get
 * back an unregister function. Components render nothing when they do not apply (no dead buttons are ever rendered by the host).
 */
export interface Entry<P> {
  id: string;
  order: number;
  component: ComponentType<P>;
}

export function createRegistry<P>() {
  const items = signal<Entry<P>[]>([]);
  return {
    /** Reactive list (reading `.value` inside a component subscribes it). Sorted by order, then id. */
    list: () => items.value,
    register(id: string, order: number, component: ComponentType<P>): () => void {
      items.value = [...items.value.filter((e) => e.id !== id), { id, order, component }].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
      return () => {
        items.value = items.value.filter((e) => e.id !== id || e.component !== component);
      };
    },
    clear: () => {
      items.value = [];
    },
  };
}

export function createKeyedRegistry<P>() {
  const map = signal<ReadonlyMap<string, ComponentType<P>>>(new Map());
  return {
    get: (key: string): ComponentType<P> | undefined => map.value.get(key),
    register(key: string, component: ComponentType<P>): () => void {
      map.value = new Map(map.value).set(key, component);
      return () => {
        if (map.peek().get(key) !== component) return;
        const m = new Map(map.peek());
        m.delete(key);
        map.value = m;
      };
    },
  };
}
