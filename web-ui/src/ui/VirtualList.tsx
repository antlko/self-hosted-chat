import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { createFlip } from './flip';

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
  /** Better guess for a row that was never measured (kind, text length...). Must be deterministic per item. Falls back to `estimate`. */
  estimateOf?: (item: T) => number;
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
  /** Offset of the anchor row as of the last reconcile: the next correction is the DELTA against it, applied to the LIVE scrollTop. */
  anchorOff: number;
  /** An explicit target (initial position, scrollToKey) places the anchor at `anchorDelta` below the top once; afterwards corrections are relative. */
  absolute: boolean;
  start: number;
  end: number;
  plan: { top: number; start: number; end: number };
  settle: number;
  /** Block padding of .vl-inner (top + bottom): part of the scrollable height but not of the row offsets. */
  pad: number;
  pin: number;
  n: number;
  /** Rows were positioned once already (the first placement only takes a snapshot for the glide). */
  glideItems: unknown;
  /** Until this time (performance.now) a data change is still settling (rows measured over several commits): JS keeps the position, browser anchoring is off. */
  guardUntil: number;
  guardTimer?: ReturnType<typeof setTimeout>;
  glideVh: number;
  /** How often each row's measured height changed since the items last changed / the width last changed (see MAX_CHURN). */
  churn: Map<string, number>;
  width: number;
}

/** Rows that glide when the bottom-stuck list changes: only the ones nearest the bottom, so a long history never animates hundreds of nodes. */
const GLIDE_ROWS = 40;
/** Distance from the bottom (px) within which the list counts as stuck to it. */
const STUCK_PX = 4;

/** How long after rows were added / removed the JS keeps the position (rows rendered by the change get measured over a few commits). */
const SETTLE_MS = 700;
/**
 * A row whose height keeps changing without the data or the width changing (a layout that depends on its own size, a scrollbar flicker) would make the
 * measure -> render -> measure cycle run forever and freeze the tab. After this many changes the last accepted height is kept until the items or the width change.
 */
const MAX_CHURN = 6;
/** Viewport height changes up to this size (the composer growing a line, not the on-screen keyboard) glide as well. */
const GLIDE_VH_MAX = 160;
const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Chromium and Firefox keep the visible row in place themselves (CSS scroll anchoring, `overflow-anchor: auto`), compositor-aware: a size change above the
 * viewport during a wheel / momentum scroll does not fight the gesture. Writing scrollTop from JS in that moment resets the compositor's scroll
 * and snaps the list back (the "jerk"). So where the browser can do it, JS only plans the rendered window and never writes the correction;
 * Safari (no scroll anchoring) keeps the JS compensation.
 */
const nativeAnchoring = (): boolean => typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto');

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
      anchorOff: 0,
      absolute: init !== 'bottom',
      start: 0,
      end: 0,
      plan: { top: 0, start: 0, end: 0 },
      settle: 0,
      pad: 0,
      pin: -1,
      n: 0,
      glideItems: null,
      guardUntil: 0,
      glideVh: 0,
      churn: new Map(),
      width: 0,
    };
  }
  const s = sref.current;
  const flip = useRef<ReturnType<typeof createFlip> | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  // ---- offsets (only when the items or a measured height changed) ----
  const n = items.length;
  s.n = n;
  if (s.lastItems !== items || s.lastHv !== s.hv) {
    if (s.offsets.length < n + 1) s.offsets = new Float64Array(Math.max(n + 1, s.offsets.length * 2));
    // unmeasured rows use a CONSTANT estimate: a moving average would shift every unmeasured row above the viewport on each measurement
    const avg = estimate;
    const est = props.estimateOf;
    if (s.lastItems !== items) s.churn.clear();
    const idx = s.lastItems !== items ? new Map<string, number>() : s.index;
    let y = 0;
    for (let i = 0; i < n; i++) {
      const k = keyOf(items[i]!);
      if (s.lastItems !== items) idx.set(k, i);
      s.offsets[i] = y;
      y += s.heights.get(k) ?? (est ? est(items[i]!) : avg);
    }
    s.offsets[n] = y;
    s.index = idx;
    s.lastItems = items;
    s.lastHv = s.hv;
  }

  function computePlan(): { top: number; start: number; end: number } {
    const n = s.n;
    const total = n ? s.offsets[n]! : 0;
    const maxTop = Math.max(0, total + s.pad - s.vh);
    let top = s.top;
    if (s.stuck) top = maxTop;
    else if (s.anchorKey !== null) {
      const i = s.index.get(s.anchorKey);
      if (i !== undefined) {
        // Relative to the LIVE scroll position: a momentum / wheel scroll has moved on since the last scroll event we handled, and
        // writing an absolute position computed from that older one snaps the list back (the jerk). Only the size change above the anchor is applied.
        if (s.absolute) top = s.offsets[i]! - s.anchorDelta;
        else top = (scroller.current ? scroller.current.scrollTop : s.top) + (s.offsets[i]! - s.anchorOff);
      }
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
  // Rows were added / removed (an older page, a delete): the browser must not also compensate (it does not at scrollTop 0, and when it does the two
  // would add up), so its anchoring is off for this commit and the delta is written below; the layout effect switches it back on.
  if (s.glideItems !== null && s.glideItems !== items) s.guardUntil = performance.now() + SETTLE_MS;
  if (scroller.current && nativeAnchoring() && performance.now() < s.guardUntil) scroller.current.style.overflowAnchor = 'none';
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
    return { atBottom: total + s.pad - top - s.vh < 48, first, last, start: s.plan.start, end: s.plan.end, scrollTop: top };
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
        const c = (s.churn.get(k) ?? 0) + 1;
        s.churn.set(k, c);
        if (c > MAX_CHURN) continue; // oscillating row: keep the height we have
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
    const inner = el.firstElementChild;
    if (inner) {
      const cs = getComputedStyle(inner);
      const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      if (Math.abs(pad - s.pad) >= 0.5) {
        s.pad = pad;
        changed = true;
      }
    }
    if (changed && s.settle < (performance.now() < s.guardUntil ? 12 : 4)) {
      s.settle++;
      s.hv++;
      force(0);
      return; // re-render with exact offsets before placing the scroll position
    }
    s.settle = 0;
    // 2. place
    // relative corrections are the browser's job where it anchors natively (see above); explicit targets and the stuck bottom are always written
    // Exception: the rows changed (an older page was prepended, a row was removed) and the browser did NOT keep the view (anchoring is off at
    // scrollTop 0 and after programmatic scrolls): then the delta is written once. Pure re-measurements are never written.
    const settling = performance.now() < s.guardUntil;
    const native = nativeAnchoring() && !s.absolute && !s.stuck && !settling;
    if (!native && Math.abs(el.scrollTop - s.plan.top) > 0.5) el.scrollTop = s.plan.top;
    if (settling) {
      clearTimeout(s.guardTimer);
      s.guardTimer = setTimeout(() => {
        el.style.overflowAnchor = ''; // the browser anchors again
        force(0);
      }, Math.max(0, s.guardUntil - performance.now()) + 20);
    } else el.style.overflowAnchor = '';
    s.top = el.scrollTop;
    if (s.anchorKey !== null) {
      const ai = s.index.get(s.anchorKey);
      if (ai !== undefined) {
        s.anchorOff = s.offsets[ai]!;
        s.absolute = false;
      }
    }
    // 3. glide: when the list is stuck to the bottom and rows were appended (a sent / incoming message) or the viewport changed a little (the composer
    // grew), the rows that moved slide from their old place instead of jumping (FLIP, transform only; nothing when the user prefers reduced motion).
    flip.current ??= createFlip({ durationMs: 200, reduced: reducedMotion, top: (r) => r.offsetTop - el.scrollTop });
    const rowsNow = [...el.querySelectorAll<HTMLElement>('[data-k]')].slice(-GLIDE_ROWS).map((r) => ({ id: r.dataset.k!, el: r }));
    const vhd = Math.abs(s.vh - s.glideVh);
    if (s.glideItems !== null && s.stuck && (s.glideItems !== propsRef.current.items || (vhd >= 1 && vhd <= GLIDE_VH_MAX))) flip.current.play(rowsNow);
    else flip.current.snapshot(rowsNow);
    s.glideItems = propsRef.current.items;
    s.glideVh = s.vh;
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
      // "stuck" (JS rewrites scrollTop to the bottom on every commit) only within a few px of the real bottom; the looser 48 px of `atBottom`
      // is for the jump button. A wider band made JS fight a wheel / momentum scroll in the last 48 px (the list snapped back and forth).
      s.stuck = s.n ? s.offsets[s.n]! + s.pad - top - s.vh < STUCK_PX : v.atBottom;
      const n = s.n;
      if (n) {
        let i = lowerBound(s.offsets, n, top);
        // never anchor on a date header: when an older page of the same day is prepended the header stays at index 0 and would report "nothing moved"
        const isH = propsRef.current.isHeader;
        while (isH && i + 1 < n && isH(propsRef.current.items[i]!)) i++;
        s.anchorKey = propsRef.current.keyOf(propsRef.current.items[i]!);
        s.anchorDelta = s.offsets[i]! - top;
        s.anchorOff = s.offsets[i]!;
        s.absolute = false;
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
        if (Math.abs(el.clientWidth - s.width) >= 1) {
          s.width = el.clientWidth;
          s.churn.clear(); // a real width change legitimately re-flows every row
        }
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
        s.absolute = true;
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
    <div class={`vl ${nativeAnchoring() ? 'vl-native ' : ''}${props.class ?? ''}`} ref={scroller} role="list" aria-label={props.label}>
      <div class="vl-inner">
        {pinned}
        <div class="vl-pad" style={{ height: `${padTop}px` }} />
        {rows}
        <div class="vl-pad" style={{ height: `${padBottom}px` }} />
      </div>
    </div>
  );
}
