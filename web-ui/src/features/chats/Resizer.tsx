import { useEffect, useRef } from 'preact/hooks';
import { t } from '../../i18n';
import { SIDEBAR_DEFAULT, SIDEBAR_RAIL, clampWidth, dragWidth, loadWidth, maxWidth, saveWidth, setRail, stepWidth } from './sidebarWidth';

const STEP = 16;

export function applyWidth(target: HTMLElement, w: number): number {
  const c = clampWidth(w);
  target.style.setProperty('--sidebar-w', `${c}px`);
  const rail = c === SIDEBAR_RAIL;
  if (rail) target.setAttribute('data-rail', '');
  else target.removeAttribute('data-rail');
  setRail(rail);
  return c;
}

/**
 * Draggable divider between the chat list and the chat. Pointer events with capture, rAF-throttled writes of a CSS variable
 * (no re-render), clamp 260 px .. 70 % of the viewport, below 150 px snaps to the avatar rail (80 px), persisted in localStorage.
 * Double-click toggles rail/default; arrow keys, Home/End resize when focused.
 */
export function Resizer({ target }: { target: { current: HTMLElement | null } }) {
  const st = useRef({ startX: 0, startW: 0, w: loadWidth(), raf: 0, active: false });
  const sepRef = useRef<HTMLDivElement>(null);
  const sync = (w: number) => {
    const el = target.current;
    if (el) st.current.w = applyWidth(el, w);
    sepRef.current?.setAttribute('aria-valuenow', String(st.current.w));
    sepRef.current?.setAttribute('aria-valuemax', String(maxWidth()));
  };
  useEffect(() => {
    const f = () => sync(st.current.w); // a smaller window lowers the maximum
    addEventListener('resize', f);
    return () => removeEventListener('resize', f);
  }, []);
  const dir = () => (getComputedStyle(document.documentElement).direction === 'rtl' ? -1 : 1);

  return (
    <div
      ref={sepRef}
      class="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('chats.resize')}
      aria-valuemin={SIDEBAR_RAIL}
      aria-valuemax={maxWidth()}
      aria-valuenow={st.current.w}
      tabIndex={0}
      onPointerDown={(e) => {
        const s = st.current;
        s.active = true;
        s.startX = e.clientX;
        s.startW = target.current?.getBoundingClientRect ? (parseFloat(getComputedStyle(target.current).getPropertyValue('--sidebar-w')) || s.w) : s.w;
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        (e.currentTarget as HTMLElement).classList.add('drag');
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const s = st.current;
        if (!s.active) return;
        const x = e.clientX;
        if (s.raf) cancelAnimationFrame(s.raf);
        s.raf = requestAnimationFrame(() => {
          s.raf = 0;
          sync(dragWidth(s.startW + (x - s.startX) * dir(), s.w));
        });
      }}
      onPointerUp={(e) => {
        const s = st.current;
        if (!s.active) return;
        s.active = false;
        if (s.raf) {
          cancelAnimationFrame(s.raf);
          s.raf = 0;
          sync(dragWidth(s.startW + (e.clientX - s.startX) * dir(), s.w));
        }
        (e.currentTarget as HTMLElement).classList.remove('drag');
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
        saveWidth(s.w);
      }}
      onPointerCancel={(e) => {
        st.current.active = false;
        (e.currentTarget as HTMLElement).classList.remove('drag');
      }}
      onDblClick={() => {
        sync(st.current.w === SIDEBAR_RAIL ? SIDEBAR_DEFAULT : SIDEBAR_RAIL);
        saveWidth(st.current.w);
      }}
      onKeyDown={(e) => {
        const d = dir();
        let w: number | null = null;
        if (e.key === 'ArrowLeft') w = stepWidth(st.current.w, -STEP * d);
        else if (e.key === 'ArrowRight') w = stepWidth(st.current.w, STEP * d);
        else if (e.key === 'Home') w = SIDEBAR_RAIL;
        else if (e.key === 'End') w = maxWidth();
        else if (e.key === 'Enter') w = st.current.w === SIDEBAR_RAIL ? SIDEBAR_DEFAULT : SIDEBAR_RAIL;
        if (w === null) return;
        e.preventDefault();
        sync(w);
        saveWidth(st.current.w);
      }}
    />
  );
}
