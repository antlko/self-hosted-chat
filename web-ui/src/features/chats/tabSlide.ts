import { reducedMotion } from '../../ui/motion';

/**
 * The chat-list tab change: the new list slides in from the side its tab sits on while the old one slides out the other way (Telegram's page slide).
 * The old rows are already gone when the new tab renders, so `snapshotRows` (called in the render pass, while the DOM still shows the old tab) clones the
 * first screen of them into a visual-only ghost. Transform / opacity only (compositor), one layer each, removed when done. A change during a slide cancels
 * both and starts again from where the old list visibly is. Reduced motion / low-effects: no ghost, no move, just a short fade of the new list.
 */
const GHOST_ROWS = 16;
export const SLIDE_MS = 260;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** A static, inert copy of the first rows of `ul` with its scroll position applied. It never answers to clicks, focus or assistive technology. */
export function snapshotRows(ul: HTMLElement): HTMLElement {
  const g = document.createElement('div');
  g.className = 'tab-ghost';
  g.setAttribute('aria-hidden', 'true');
  g.setAttribute('inert', '');
  const list = document.createElement('ul');
  list.className = 'tab-ghost-rows';
  list.style.transform = `translateY(${-ul.scrollTop}px)`;
  const top = ul.scrollTop - 400; // rows far above the viewport are never seen
  let n = 0;
  for (const li of Array.from(ul.children)) {
    const el = li as HTMLElement;
    if (el.offsetTop + el.offsetHeight < top) continue;
    if (n++ >= GHOST_ROWS + Math.ceil(ul.scrollTop / 72)) break;
    const c = el.cloneNode(true) as HTMLElement;
    c.removeAttribute('data-id');
    c.removeAttribute('style');
    c.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    c.querySelectorAll('[data-testid]').forEach((x) => x.removeAttribute('data-testid'));
    c.querySelectorAll('a,button').forEach((x) => x.setAttribute('tabindex', '-1'));
    list.appendChild(c);
  }
  g.appendChild(list);
  return g;
}

const gen = new WeakMap<Element, number>();

/** Slides `el` (the new list) in from `dir` (+1 = from the right in LTR, -1 = from the left, 0 = no direction) and the `ghost` of the old one out. */
export function slideList(el: HTMLElement, ghost: HTMLElement | null, dir: number): void {
  const host = el.parentElement;
  if (typeof el.animate !== 'function' || !host) return;
  const flat = reducedMotion() || dir === 0; // low-effects mode only drops glass, the slide is transform-only
  // where the list visibly is right now (a slide may be running): the old copy continues from there
  const off = el.getBoundingClientRect().left - host.getBoundingClientRect().left - el.offsetLeft;
  el.getAnimations?.().forEach((a) => a.cancel());
  host.querySelectorAll(':scope > .tab-ghost').forEach((g) => g.remove());
  host.classList.remove('tab-sliding');
  const id = (gen.get(host) ?? 0) + 1;
  gen.set(host, id);
  if (flat) {
    el.animate([{ opacity: 0, transform: 'none' }, { opacity: 1, transform: 'none' }], { duration: reducedMotion() ? 120 : 200, easing: EASE });
    return;
  }
  const w = el.offsetWidth || host.clientWidth || 360;
  el.scrollTop = 0; // a new list starts at its top, like the old one leaving
  host.classList.add('tab-sliding');
  const inc = el.animate([{ transform: `translateX(${dir * w}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_MS, easing: EASE });
  let out: Animation | null = null;
  if (ghost) {
    ghost.style.cssText = `inset-inline-start:${el.offsetLeft}px;inset-block-start:${el.offsetTop}px;inline-size:${w}px;block-size:${el.offsetHeight}px`;
    el.after(ghost);
    out = ghost.animate([{ transform: `translateX(${off}px)`, opacity: 1 }, { transform: `translateX(${-dir * w}px)`, opacity: 0.3 }], { duration: SLIDE_MS, easing: EASE, fill: 'forwards' });
  }
  const done = (): void => {
    if (gen.get(host) !== id) return; // a newer slide owns the host now
    ghost?.remove();
    host.classList.remove('tab-sliding');
  };
  void Promise.allSettled([inc.finished, out?.finished]).then(done);
}

/** Horizontal swipe on the list = the next / previous tab. Touch and pen only; ignored while a pinned row is being dragged. Returns the detach function. */
export function attachTabSwipe(ul: HTMLElement, go: (step: 1 | -1) => void): () => void {
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;
  let id = -1;
  const reset = (): void => {
    id = -1;
  };
  const down = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' || !e.isPrimary || ul.classList.contains('reordering')) return;
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    t0 = e.timeStamp;
  };
  const up = (e: PointerEvent): void => {
    if (e.pointerId !== id) return;
    reset();
    const dx = e.clientX - x0;
    const dy = e.clientY - y0;
    if (ul.classList.contains('reordering') || e.timeStamp - t0 > 600 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 2) return;
    const swallow = (c: Event): void => {
      c.stopPropagation();
      c.preventDefault();
    };
    ul.addEventListener('click', swallow, { capture: true, once: true }); // the browser may still send the click that ends the gesture: it must not open a row
    setTimeout(() => ul.removeEventListener('click', swallow, true), 350);
    go(dx < 0 ? 1 : -1); // dragging the content to the left reveals the next tab (the caller mirrors this for RTL)
  };
  ul.addEventListener('pointerdown', down);
  ul.addEventListener('pointerup', up);
  ul.addEventListener('pointercancel', reset);
  return () => {
    ul.removeEventListener('pointerdown', down);
    ul.removeEventListener('pointerup', up);
    ul.removeEventListener('pointercancel', reset);
  };
}
