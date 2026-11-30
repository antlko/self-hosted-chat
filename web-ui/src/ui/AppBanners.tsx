import { useLayoutEffect, useRef } from 'preact/hooks';
import { appBanners } from './extensions';

/**
 * Host of the `appBanners` registry: a fixed strip above every screen. Whatever it renders is measured and published as
 * `--banner-h`; the app grid and the overlay host start below it, and `--safe-t` becomes 0 (the strip already covers the notch).
 */
export function AppBanners() {
  const list = appBanners.list();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const apply = (): void => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) {
        root.style.setProperty('--banner-h', `${h}px`);
        root.style.setProperty('--safe-t', '0px');
      } else {
        root.style.removeProperty('--banner-h');
        root.style.removeProperty('--safe-t');
      }
    };
    apply();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--banner-h');
      root.style.removeProperty('--safe-t');
    };
  }, []);
  return (
    <div class="app-banners" ref={ref}>
      {list.map((e) => (
        <e.component key={e.id} />
      ))}
    </div>
  );
}
