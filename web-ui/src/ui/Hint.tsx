import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

const MARGIN = 8;

/** The box the tip must stay inside: the nearest clipping ancestor (the app column on desktop) cut to the viewport. */
function bounds(el: HTMLElement): { left: number; right: number } {
  let left = 0;
  let right = window.innerWidth;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowX;
    if (o !== 'visible') {
      const r = p.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
      break;
    }
  }
  return { left, right };
}

/** A small "i" in a circle: the long explanation lives in the tooltip (hover, focus or tap), not on the screen. The text stays in the DOM for screen readers. */
export function Hint({ id, children }: { id?: string; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const shown = open || hover;

  // the tip is shown by CSS at the same commit: measure it before paint and shift it back inside its clipping box
  useLayoutEffect(() => {
    const t = tip.current;
    if (!shown || !t || !root.current) return;
    const b = bounds(root.current);
    t.style.translate = '';
    t.style.maxInlineSize = `${Math.max(120, Math.min(280, b.right - b.left - 2 * MARGIN))}px`;
    const r = t.getBoundingClientRect();
    let dx = 0;
    if (r.right > b.right - MARGIN) dx = b.right - MARGIN - r.right;
    if (r.left + dx < b.left + MARGIN) dx = b.left + MARGIN - r.left;
    if (dx) t.style.translate = `${Math.round(dx)}px 0`;
  }, [shown]);

  return (
    <span ref={root} class={`hint${open ? ' open' : ''}`} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button type="button" class="hint-btn" aria-label="i" aria-describedby={id} aria-expanded={open} onClick={() => setOpen((v) => !v)} onBlur={() => { setOpen(false); setHover(false); }} onFocus={() => setHover(true)}>
        i
      </button>
      <span ref={tip} id={id} role="tooltip" class="hint-tip">
        {children}
      </span>
    </span>
  );
}
