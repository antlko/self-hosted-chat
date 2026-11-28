import { useRef } from 'preact/hooks';
import { t } from '../../i18n';
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, clampWidth, loadWidth, saveWidth } from './sidebarWidth';

const STEP = 16;

export function applyWidth(target: HTMLElement, w: number): number {
  const c = clampWidth(w);
  target.style.setProperty('--sidebar-w', `${c}px`);
  return c;
}

/**
 * Draggable divider between the chat list and the chat. Pointer events with capture, rAF-throttled writes of a CSS variable
 * (no re-render), clamp 260-480 px, persisted in localStorage. Double-click resets; arrow keys resize when focused.
 */
export function Resizer({ target }: { target: { current: HTMLElement | null } }) {
  const st = useRef({ startX: 0, startW: 0, w: loadWidth(), raf: 0, active: false });
  const sepRef = useRef<HTMLDivElement>(null);
  const sync = (w: number) => {
    const el = target.current;
    if (el) st.current.w = applyWidth(el, w);
    sepRef.current?.setAttribute('aria-valuenow', String(st.current.w));
  };
  const dir = () => (getComputedStyle(document.documentElement).direction === 'rtl' ? -1 : 1);

  return (
    <div
      ref={sepRef}
      class="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('chats.resize')}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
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
          sync(s.startW + (x - s.startX) * dir());
        });
      }}
      onPointerUp={(e) => {
        const s = st.current;
        if (!s.active) return;
        s.active = false;
        if (s.raf) {
          cancelAnimationFrame(s.raf);
          s.raf = 0;
          sync(s.startW + (e.clientX - s.startX) * dir());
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
        sync(SIDEBAR_DEFAULT);
        saveWidth(SIDEBAR_DEFAULT);
      }}
      onKeyDown={(e) => {
        const d = dir();
        let w: number | null = null;
        if (e.key === 'ArrowLeft') w = st.current.w - STEP * d;
        else if (e.key === 'ArrowRight') w = st.current.w + STEP * d;
        else if (e.key === 'Home') w = SIDEBAR_MIN;
        else if (e.key === 'End') w = SIDEBAR_MAX;
        else if (e.key === 'Enter') w = SIDEBAR_DEFAULT;
        if (w === null) return;
        e.preventDefault();
        sync(w);
        saveWidth(st.current.w);
      }}
    />
  );
}
