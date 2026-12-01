import { useLayoutEffect, useRef, useState } from 'preact/hooks';

const PX_PER_S = 28;

/**
 * One line of text. When it fits it is plain text; when it is wider than its box it slides to its end and back like a ticker (with a pause at
 * both ends), so the whole sentence can be read without a tooltip. Respects "reduce motion" (then it just stays clipped with an ellipsis).
 */
export function Marquee({ text, class: cls = '' }: { text: string; class?: string }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const over = Math.ceil(i.offsetWidth - o.clientWidth);
      setShift(over > 1 ? over : 0);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    return () => ro.disconnect();
  }, [text]);
  const rtl = typeof getComputedStyle === 'function' && outer.current ? getComputedStyle(outer.current).direction === 'rtl' : false;
  // the keyframes spend 28% of the cycle on each slide and 22% resting at each end
  const dur = shift ? Math.max(5, shift / PX_PER_S / 0.28) : 0;
  return (
    <span ref={outer} class={`marquee ${cls}${shift ? ' run' : ''}`}>
      <span ref={inner} class="marquee-in" style={shift ? { '--shift': `${rtl ? shift : -shift}px`, '--dur': `${dur.toFixed(2)}s` } : undefined}>
        {text}
      </span>
    </span>
  );
}
