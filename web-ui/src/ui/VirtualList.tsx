import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';

/**
 * Bottom-anchored windowed list with variable row heights (hand-rolled; see docs/UX.md for the virtua comparison).
 *  - Only rows near the viewport are in the DOM; the rest is two spacer divs.
 *  - Row heights are measured after every commit (one batched read pass) and by one ResizeObserver afterwards; unmeasured rows use the running average.
 *  - Scroll anchoring is manual (Safari has no overflow-anchor): the first visible row + its offset is kept stable across prepends,
 *    measurement corrections and container resizes (keyboard); when the user is at the bottom the bottom edge is kept instead.
 */
export interface VListApi {
  scrollToBottom(smooth?: boolean): void;
  scrollToKey(key: string, offset?: number): void;
  isAtBottom(): boolean;
}
export interface VListViewport {
  atBottom: boolean;
  first: number;
  last: number;
  start: number;
  end: number;
  scrollTop: number;
}
export interface VListProps<T> {
  items: T[];
  keyOf: (item: T) => string;
  render: (item: T, index: number) => ComponentChildren;
  estimate: number;
  overscan?: number;
  initial: 'bottom' | { key: string; offset: number };
  apiRef?: { current: VListApi | null };
  onViewport?: (v: VListViewport) => void;
  /** Rows for which this returns true are "date headers": the one governing the first rendered row stays pinned at the top. */
  isHeader?: (item: T) => boolean;
  class?: string;
  label?: string;
}

interface S {
  heights: Map<string, number>;
  sum: number;
  count: number;
  hv: number;
  offsets: Float64Array;
  index: Map<string, number>;
  lastItems: unknown;
  lastHv: number;
  top: number;
  vh: number;
  stuck: boolean;
  anchorKey: string | null;
  anchorDelta: number;
  start: number;
  end: number;
  plan: { top: number; start: number; end: number };
  settle: number;
  pin: number;
  n: number;
}

function lowerBound(a: Float64Array, n: number, x: number): number {
  // largest i in [0, n-1] with a[i] <= x
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid]! <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function VirtualList<T>(props: VListProps<T>) {
  const { items, keyOf, render, estimate } = props;
  const overscan = props.overscan ?? 500;
  const scroller = useRef<HTMLDivElement>(null);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const sref = useRef<S | null>(null);
  if (!sref.current) {
    const init = props.initial;
    sref.current = {
      heights: new Map(),
      sum: 0,
      count: 0,
      hv: 0,
      offsets: new Float64Array(1),
      index: new Map(),
      lastItems: null,
      lastHv: -1,
      top: 0,
      vh: typeof innerHeight === 'number' ? innerHeight : 600,
      stuck: init === 'bottom',
      anchorKey: init === 'bottom' ? null : init.key,
      anchorDelta: init === 'bottom' ? 0 : init.offset,
      start: 0,
      end: 0,
      plan: { top: 0, start: 0, end: 0 },
      settle: 0,
      pin: -1,
      n: 0,
    };
  }
  const s = sref.current;
  const propsRef = useRef(props);
  propsRef.current = props;

  // ---- offsets (only when the items or a measured height changed) ----
  const n = items.length;
  s.n = n;
  if (s.lastItems !== items || s.lastHv !== s.hv) {
    if (s.offsets.length < n + 1) s.offsets = new Float64Array(Math.max(n + 1, s.offsets.length * 2));
    // unmeasured rows use a CONSTANT estimate: a moving average would shift every unmeasured row above the viewport on each measurement
    const avg = estimate;
    const idx = s.lastItems !== items ? new Map<string, number>() : s.index;
    let y = 0;
    for (let i = 0; i < n; i++) {
      const k = keyOf(items[i]!);
      if (s.lastItems !== items) idx.set(k, i);
      s.offsets[i] = y;
      y += s.heights.get(k) ?? avg;
    }
    s.offsets[n] = y;
    s.index = idx;
    s.lastItems = items;
    s.lastHv = s.hv;
  }

  function computePlan(): { top: number; start: number; end: number } {
    const n = s.n;
    const total = n ? s.offsets[n]! : 0;
    const maxTop = Math.max(0, total - s.vh);
    let top = s.top;
    if (s.stuck) top = maxTop;
    else if (s.anchorKey !== null) {
      const i = s.index.get(s.anchorKey);
      if (i !== undefined) top = s.offsets[i]! - s.anchorDelta;
    }
    top = Math.min(Math.max(0, top), maxTop);
    if (!n) return { top: 0, start: 0, end: 0 };
    const start = lowerBound(s.offsets, n, Math.max(0, top - overscan));
    let end = lowerBound(s.offsets, n, top + s.vh + overscan);
    end = Math.min(n, end + 1);
    return { top, start, end };
  }
  function pinFor(top: number): number {
    const n = s.n;
    if (!propsRef.current.isHeader || !n) return -1;
    const f = lowerBound(s.offsets, n, top + 1);
    let h = f;
    while (h >= 0 && !propsRef.current.isHeader(propsRef.current.items[h]!)) h--;
    return h >= 0 && h < f ? h : -1;
  }
  const plan = computePlan();
  s.pin = pinFor(plan.top);
  s.plan = plan;
  s.start = plan.start;
  s.end = plan.end;

  // ---- viewport info for the parent ----
  function viewport(top: number): VListViewport {
    const n = s.n;
    const total = n ? s.offsets[n]! : 0;
    const first = n ? lowerBound(s.offsets, n, top) : 0;
    const last = n ? lowerBound(s.offsets, n, top + s.vh - 1) : 0;
    return { atBottom: total - top - s.vh < 48, first, last, start: s.plan.start, end: s.plan.end, scrollTop: top };
  }

  // ---- after every commit: measure, then place the scroll position ----
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // 1. measure rendered rows (reads only)
    const rows = el.querySelectorAll<HTMLElement>('[data-k]');
    let changed = false;
    for (const r of rows) {
      const h = r.offsetHeight;
      const k = r.dataset.k!;
      const prev = s.heights.get(k);
      if (prev === undefined) {
        s.sum += h;
        s.count++;
        s.heights.set(k, h);
        changed = true;
      } else if (Math.abs(prev - h) >= 1) {
        s.sum += h - prev;
        s.heights.set(k, h);
        changed = true;
      }
    }
    const ch = el.clientHeight;
    if (ch && Math.abs(ch - s.vh) >= 1) {
      s.vh = ch;
      changed = true;
    }
    if (changed && s.settle < 4) {
      s.settle++;
      s.hv++;
      force(0);
      return; // re-render with exact offsets before placing the scroll position
    }
    s.settle = 0;
    // 2. place
    if (Math.abs(el.scrollTop - s.plan.top) > 0.5) el.scrollTop = s.plan.top;
    s.top = el.scrollTop;
    const v = viewport(s.top);
    propsRef.current.onViewport?.(v);
  });

  // ---- scrolling ----
  useEffect(() => {
    const el = scroller.current!;
    const onScroll = () => {
      const top = el.scrollTop;
      s.top = top;
      const v = viewport(top);
      s.stuck = v.atBottom;
      const n = s.n;
      if (n) {
        const i = lowerBound(s.offsets, n, top);
        s.anchorKey = propsRef.current.keyOf(propsRef.current.items[i]!);
        s.anchorDelta = s.offsets[i]! - top;
        if (s.stuck) s.anchorKey = null;
      }
      const p = computePlan();
      if (p.start !== s.start || p.end !== s.end || pinFor(top) !== s.pin) force(0);
      else propsRef.current.onViewport?.({ ...v, start: s.start, end: s.end });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // ---- later size changes (images, fonts, width changes): one observer, rAF-deferred to avoid RO loops ----
  useEffect(() => {
    const el = scroller.current!;
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        s.settle = 0;
        force(0);
      });
    });
    ro.observe(el);
    const inner = el.firstElementChild;
    if (inner) ro.observe(inner);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // ---- API ----
  useEffect(() => {
    const api: VListApi = {
      isAtBottom: () => s.stuck,
      scrollToBottom(smooth) {
        const el = scroller.current;
        if (!el) return;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (smooth && !reduced && dist < s.vh * 4 && 'scrollBehavior' in document.documentElement.style) {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          // Heights of unmeasured rows are estimates: while the animation runs they get measured and the real bottom moves away,
          // so the animation can stop short of it. Land exactly once it has stopped.
          let done = false;
          const land = () => {
            if (done) return;
            done = true;
            el.removeEventListener('scrollend', land);
            clearTimeout(timer);
            if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
              s.stuck = true;
              s.anchorKey = null;
              force(0);
            }
          };
          const timer = setTimeout(land, 700);
          el.addEventListener('scrollend', land);
          return;
        }
        s.stuck = true;
        s.anchorKey = null;
        force(0);
      },
      scrollToKey(key, offset = 0) {
        s.stuck = false;
        s.anchorKey = key;
        s.anchorDelta = offset;
        force(0);
      },
    };
    if (props.apiRef) props.apiRef.current = api;
    return () => {
      if (props.apiRef) props.apiRef.current = null;
    };
  }, []);

  // ---- render ----
  const { start, end } = plan;
  const total = n ? s.offsets[n]! : 0;
  const padTop = n ? s.offsets[start]! : 0;
  const padBottom = n ? Math.max(0, total - s.offsets[end]!) : 0;
  const pinned: ComponentChildren = s.pin >= 0 ? <div class="vl-pin">{render(items[s.pin]!, s.pin)}</div> : null;
  const rows: ComponentChildren[] = [];
  for (let i = start; i < end; i++) {
    const it = items[i]!;
    const k = keyOf(it);
    rows.push(
      <div key={k} data-k={k} class="vl-row" role="listitem">
        {render(it, i)}
      </div>,
    );
  }
  return (
    <div class={`vl ${props.class ?? ''}`} ref={scroller} role="list" aria-label={props.label}>
      <div class="vl-inner">
        {pinned}
        <div class="vl-pad" style={{ height: `${padTop}px` }} />
        {rows}
        <div class="vl-pad" style={{ height: `${padBottom}px` }} />
      </div>
    </div>
  );
}
