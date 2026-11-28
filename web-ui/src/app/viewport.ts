/**
 * Keeps `--app-h` / `--app-top` / `--vvh` in sync with the visual viewport so the composer stays above the on-screen keyboard
 * (iOS Safari: layout viewport does not shrink; Android Chrome: visual viewport shrinks). One rAF-throttled update.
 */
export function initViewport(): () => void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  let raf = 0;
  const apply = () => {
    raf = 0;
    const h = vv ? vv.height : innerHeight;
    const top = vv ? vv.offsetTop : 0;
    root.style.setProperty('--app-h', `${Math.round(h)}px`);
    root.style.setProperty('--vvh', `${Math.round(h)}px`);
    root.style.setProperty('--app-top', `${Math.round(top)}px`);
    const kb = innerHeight - h > 120;
    if (kb) root.setAttribute('data-kb', '1');
    else root.removeAttribute('data-kb');
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(apply);
  };
  apply();
  vv?.addEventListener('resize', schedule);
  vv?.addEventListener('scroll', schedule);
  addEventListener('resize', schedule);
  addEventListener('orientationchange', schedule);
  return () => {
    vv?.removeEventListener('resize', schedule);
    vv?.removeEventListener('scroll', schedule);
    removeEventListener('resize', schedule);
    removeEventListener('orientationchange', schedule);
  };
}
