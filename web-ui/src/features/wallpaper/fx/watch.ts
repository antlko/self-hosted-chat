/**
 * One subscription for "may the animated background run now": the reduce-motion query, page visibility, the local switch (ANIM_EVENT), low-effects
 * mode changes (`<html data-lowfx>`) and whether `target` is on screen. Shared by the chat wallpaper (fx/run.ts) and the profile art.
 * `onChange(run)` is called at once and then whenever the answer's inputs change; the returned function stops everything.
 */
import { lowFx } from '../../../app/lowfx';
import { ANIM_EVENT, animatePref } from '../mesh';
import { fxRunning } from './loop';

const reduceQuery = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null);

export function watchFx(target: Element, onChange: (run: boolean) => void): () => void {
  let visible = typeof IntersectionObserver === 'undefined'; // without an observer: assume visible
  const apply = (): void =>
    onChange(fxRunning({ reduced: reduceQuery()?.matches ?? false, lowfx: lowFx(), hidden: typeof document !== 'undefined' && document.hidden, visible, pref: animatePref() }));
  const mq = reduceQuery();
  mq?.addEventListener?.('change', apply);
  document.addEventListener('visibilitychange', apply);
  window.addEventListener(ANIM_EVENT, apply);
  let io: IntersectionObserver | undefined;
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? false;
      apply();
    });
    io.observe(target);
  }
  // data-lowfx is set once at start, but a late change must not stick the loop either
  let mo: MutationObserver | undefined;
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(apply);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-lowfx'] });
  }
  apply();
  return () => {
    mq?.removeEventListener?.('change', apply);
    document.removeEventListener('visibilitychange', apply);
    window.removeEventListener(ANIM_EVENT, apply);
    io?.disconnect();
    mo?.disconnect();
  };
}
