import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

/** A small "i" in a circle: the long explanation lives in the tooltip (hover, focus or tap), not on the screen. The text stays in the DOM for screen readers. */
export function Hint({ id, children }: { id?: string; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return (
    <span class={`hint${open ? ' open' : ''}`}>
      <button type="button" class="hint-btn" aria-label="i" aria-describedby={id} aria-expanded={open} onClick={() => setOpen((v) => !v)} onBlur={() => setOpen(false)}>
        i
      </button>
      <span id={id} role="tooltip" class="hint-tip">
        {children}
      </span>
    </span>
  );
}
