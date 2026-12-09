import { signal } from '@preact/signals';

/** The web build id the server announced in its latest `welcome` (null: not connected yet, or an older / dev server that does not say). */
export const serverBuild = signal<string | null>(null);

const listeners = new Set<(build: string) => void>();

/** Called with every (re)connect's `welcome.build`. */
export function onAnnounced(cb: (build: string) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function announceBuild(build: unknown): void {
  if (typeof build !== 'string' || !build || build.length > 64) return;
  serverBuild.value = build;
  for (const l of listeners) {
    try {
      l(build);
    } catch {
      /* a broken listener never blocks the connection */
    }
  }
}
