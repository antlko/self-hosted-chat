import { signal } from '@preact/signals';

/** Bumped by the `presence` engine event and on connection changes (see state.ts wire()): components that read it re-render. */
export const presenceVersion = signal(0);
