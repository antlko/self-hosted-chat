import { signal } from '@preact/signals';
import { lsGet, lsSet } from '../../app/storage';

/** How a ```mermaid block is shown (ADR-017): as ordinary code, diagram + source, or the diagram only (with a per-block "show source" toggle). */
export type MermaidMode = 'code' | 'both' | 'diagram';
export const MERMAID_MODES: readonly MermaidMode[] = ['code', 'both', 'diagram'];
const KEY = 'md-mermaid';

const read = (): MermaidMode => {
  const v = lsGet(KEY);
  return (MERMAID_MODES as readonly (string | null)[]).includes(v) ? (v as MermaidMode) : 'diagram';
};

/** This device's choice (localStorage, never sent). Default: diagram. */
export const mermaidMode = signal<MermaidMode>(read());

export function chooseMermaidMode(m: MermaidMode): void {
  lsSet(KEY, m);
  mermaidMode.value = m;
}
