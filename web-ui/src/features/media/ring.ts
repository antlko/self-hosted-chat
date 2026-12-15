/**
 * Smooth progress ring: while `v` plays, a requestAnimationFrame loop reads `v.currentTime` and writes the SVG stroke-dashoffset straight onto the
 * circle (no Preact state, no CSS transition). The loop stops when the media pauses / ends or the page is hidden, and the returned function stops it.
 */
export function ringFrac(v: { currentTime: number; duration: number }): number {
  const d = v.duration;
  return d > 0 && Number.isFinite(d) ? Math.min(1, Math.max(0, v.currentTime / d)) : 0;
}

export function paintRing(c: SVGCircleElement, circ: number, frac: number): void {
  c.setAttribute('stroke-dashoffset', String(circ * (1 - frac)));
  c.style.opacity = frac > 0 ? '1' : '0';
}

export function trackRing(v: HTMLVideoElement, c: SVGCircleElement, circ: number): () => void {
  let id = 0;
  const paint = () => paintRing(c, circ, ringFrac(v));
  const tick = () => {
    paint();
    if (!v.paused && !v.ended && !document.hidden) id = requestAnimationFrame(tick);
    else id = 0;
  };
  const vis = () => {
    if (document.hidden) {
      cancelAnimationFrame(id);
      id = 0;
    } else if (!id && !v.paused && !v.ended) id = requestAnimationFrame(tick);
  };
  paint();
  if (!v.paused && !v.ended && !document.hidden) id = requestAnimationFrame(tick);
  document.addEventListener('visibilitychange', vis);
  return () => {
    cancelAnimationFrame(id);
    id = 0;
    document.removeEventListener('visibilitychange', vis);
  };
}
