import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PhotoItem } from '../../engine/body';
import { t } from '../../i18n';
import { clampPan, DOUBLE_TAP_SCALE, MAX_SCALE, pinchScale, swipeDecision } from '../../media/zoom';
import { openOverlay } from '../../ui/overlays';
import { IconClose } from '../../ui/Icons';
import { IconChevronLeft } from './icons';
import { useMediaUrl } from './hooks';

export function openViewer(items: PhotoItem[], index: number): void {
  openOverlay({
    id: 'media-viewer',
    label: t('media.viewer'),
    render: (close) => <Viewer items={items} start={index} close={close} />,
  });
}

interface Pt {
  x: number;
  y: number;
}
interface View {
  s: number;
  x: number;
  y: number;
}

function Slide({ it, active, onZoomChange, registerReset }: { it: PhotoItem; active: boolean; onZoomChange: (z: boolean) => void; registerReset: (fn: (() => void) | null) => void }) {
  const m = useMediaUrl(it, true);
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLDivElement>(null);
  const v = useRef<View>({ s: 1, x: 0, y: 0 });
  const pts = useRef(new Map<number, Pt>());
  const gesture = useRef<{ d0: number; s0: number; cx: number; cy: number; x0: number; y0: number; px: number; py: number } | null>(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const raf = useRef(0);

  const apply = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      if (img.current) img.current.style.transform = `translate3d(${v.current.x}px,${v.current.y}px,0) scale(${v.current.s})`;
    });
  };
  const size = () => {
    const r = stage.current!.getBoundingClientRect();
    return { w: r.width, h: r.height, left: r.left, top: r.top };
  };
  const set = (s: number, x: number, y: number, animate = false) => {
    const { w, h } = size();
    const c = clampPan(s, x, y, w, h);
    v.current = c;
    if (img.current) img.current.style.transition = animate ? 'transform 200ms cubic-bezier(.2,.8,.2,1)' : 'none';
    apply();
    onZoomChange(c.s > 1.01);
  };
  useEffect(() => {
    if (!active) return;
    registerReset(() => set(1, 0, 0));
    return () => registerReset(null);
  }, [active]);
  useEffect(() => {
    if (!active) set(1, 0, 0);
  }, [active]);

  const down = (e: PointerEvent) => {
    stage.current!.setPointerCapture(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = size();
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()] as [Pt, Pt];
      gesture.current = { d0: Math.hypot(a.x - b.x, a.y - b.y), s0: v.current.s, cx: (a.x + b.x) / 2 - r.left - r.w / 2, cy: (a.y + b.y) / 2 - r.top - r.h / 2, x0: v.current.x, y0: v.current.y, px: 0, py: 0 };
    } else if (pts.current.size === 1) {
      gesture.current = { d0: 0, s0: v.current.s, cx: 0, cy: 0, x0: v.current.x, y0: v.current.y, px: e.clientX, py: e.clientY };
      const now = performance.now();
      const lt = lastTap.current;
      if (now - lt.t < 300 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30) {
        // double tap: toggle fit <-> zoom around the tapped point
        if (v.current.s > 1.01) set(1, 0, 0, true);
        else {
          const cx = e.clientX - r.left - r.w / 2;
          const cy = e.clientY - r.top - r.h / 2;
          set(DOUBLE_TAP_SCALE, -cx * (DOUBLE_TAP_SCALE - 1), -cy * (DOUBLE_TAP_SCALE - 1), true);
        }
        lastTap.current = { t: 0, x: 0, y: 0 };
      } else lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  const move = (e: PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (pts.current.size >= 2) {
      const [a, b] = [...pts.current.values()] as [Pt, Pt];
      const s = pinchScale(g.s0, g.d0, Math.hypot(a.x - b.x, a.y - b.y));
      const k = s / g.s0;
      set(s, g.x0 * k + g.cx * (1 - k), g.y0 * k + g.cy * (1 - k));
    } else if (v.current.s > 1.01) {
      set(v.current.s, g.x0 + (e.clientX - g.px), g.y0 + (e.clientY - g.py));
    }
  };
  const up = (e: PointerEvent) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size === 1) {
      const [p] = [...pts.current.values()] as [Pt];
      gesture.current = { d0: 0, s0: v.current.s, cx: 0, cy: 0, x0: v.current.x, y0: v.current.y, px: p.x, py: p.y };
    } else if (!pts.current.size) {
      gesture.current = null;
      if (v.current.s < 1.05) set(1, 0, 0, true);
    }
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = size();
    const s = Math.max(1, Math.min(MAX_SCALE, v.current.s * Math.exp(-e.deltaY * 0.002)));
    const k = s / v.current.s;
    const cx = e.clientX - r.left - r.w / 2;
    const cy = e.clientY - r.top - r.h / 2;
    set(s, v.current.x * k + cx * (1 - k), v.current.y * k + cy * (1 - k));
  };
  useEffect(() => {
    const el = stage.current!;
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  return (
    <div ref={stage} class="vw-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-zoomed={v.current.s > 1.01 ? '1' : undefined}>
      <div ref={img} class="vw-img" data-testid="viewer-img">
        {it.thumb && !m.url && <img class="vw-thumb" src={`data:image/jpeg;base64,${it.thumb}`} alt="" draggable={false} />}
        {m.url && <img class="vw-full" src={m.url} alt="" draggable={false} decoding="async" />}
      </div>
      {m.error && (
        <button type="button" class="icon-btn vw-retry" aria-label={t('media.retry')} onClick={m.retry}>
          ↻
        </button>
      )}
    </div>
  );
}

export function Viewer({ items, start, close }: { items: PhotoItem[]; start: number; close: () => void }) {
  const [i, setI] = useState(Math.max(0, Math.min(items.length - 1, start)));
  const [zoomed, setZoomed] = useState(false);
  const [drag, setDrag] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const reset = useRef<(() => void) | null>(null);
  const drg = useRef<{ x: number; t: number; id: number } | null>(null);

  const go = (n: number) => {
    if (n < 0 || n >= items.length) return setDrag(0);
    reset.current?.();
    setI(n);
    setDrag(0);
  };
  useLayoutEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(i + (document.dir === 'rtl' ? -1 : 1));
      else if (e.key === 'ArrowLeft') go(i + (document.dir === 'rtl' ? 1 : -1));
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [i]);

  // swipe between photos: only while not zoomed (zoomed one-finger drags pan the image)
  const down = (e: PointerEvent) => {
    if (zoomed || e.pointerType === 'mouse' && e.button !== 0) return;
    drg.current = { x: e.clientX, t: performance.now(), id: e.pointerId };
  };
  const move = (e: PointerEvent) => {
    if (!drg.current || drg.current.id !== e.pointerId || zoomed) return;
    setDrag(e.clientX - drg.current.x);
  };
  const end = (e: PointerEvent) => {
    const d = drg.current;
    drg.current = null;
    if (!d || d.id !== e.pointerId || zoomed) return setDrag(0);
    const dx = e.clientX - d.x;
    const w = root.current?.clientWidth ?? 360;
    const dir = swipeDecision(dx, performance.now() - d.t, w, document.dir === 'rtl');
    go(i + dir);
  };

  return (
    <div class="vw" ref={root} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <div class="vw-strip" style={{ transform: `translate3d(${drag}px,0,0)`, transition: drag ? 'none' : undefined }}>
        {items.map((it, k) =>
          Math.abs(k - i) <= 1 ? (
            <div key={it.mediaId} class="vw-slide" style={{ insetInlineStart: `${(k - i) * 100}%` }} aria-hidden={k !== i ? 'true' : undefined}>
              <Slide it={it} active={k === i} onZoomChange={(z) => k === i && setZoomed(z)} registerReset={(fn) => k === i && (reset.current = fn)} />
            </div>
          ) : null,
        )}
      </div>
      <div class="vw-top">
        <button type="button" class="icon-btn vw-btn" aria-label={t('common.close')} onClick={close}>
          <IconClose />
        </button>
        {items.length > 1 && (
          <span class="vw-count" aria-live="polite">
            {i + 1} / {items.length}
          </span>
        )}
      </div>
      {items.length > 1 && i > 0 && (
        <button type="button" class="icon-btn vw-btn vw-nav vw-prev" aria-label={t('media.prev')} onClick={() => go(i - 1)}>
          <IconChevronLeft />
        </button>
      )}
      {items.length > 1 && i < items.length - 1 && (
        <button type="button" class="icon-btn vw-btn vw-nav vw-next" aria-label={t('media.next')} onClick={() => go(i + 1)}>
          <IconChevronLeft />
        </button>
      )}
    </div>
  );
}
