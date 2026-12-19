import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { createFlip } from './flip';
import { reducedMotion } from './motion';

/**
 * Bottom-anchored message list (the file keeps its old name). Deliberately simple:
 *  - EVERY loaded item is in the DOM; the browser skips layout and paint of the off-screen ones (`content-visibility: auto` on `.vl-row`).
 *    Nothing is measured into state, so there is no measure -> render -> measure cycle that could ever spin: the only thing the list ever
 *    writes after a commit is `scrollTop`, and writing it never changes a size.
 *  - Stuck to the bottom: the bottom edge is re-pinned after every commit and whenever the content / the viewport resizes.
 *  - Away from the bottom: one anchor row (first visible) keeps its place. Chromium / Firefox do that natively; the code only fixes what the
 *    browser did not (nothing is anchored at scrollTop 0, Safari has no anchoring) and never while a wheel / momentum scroll is running
 *    (writing scrollTop then resets the compositor's scroll: the "jerk").
 *  - Date headers are ordinary in-flow rows (a divider between days), one wrapper per day; they are never sticky or floating.
 *  - While the USER scrolls, one separate overlay (a sibling of the scroller, pointer-events none, aria-hidden) shows the day of the topmost
 *    header, hidden while that day's own in-flow separator is still on screen (no double draw); it fades FLOAT_MS after the last scroll.
 */
export interface VListApi {
  scrollToBottom(smooth?: boolean): void;
  scrollToKey(key: string, offset?: number): void;
  isAtBottom(): boolean;
}
export interface VListViewport {
  atBottom: boolean;
  /** Index (in `items`) of the first / last row that is at least partly visible. */
  first: number;
  last: number;
  scrollTop: number;
  /** Pixels between the end of the content and the bottom of the viewport (0 = scrolled to the very bottom). */
  gap: number;
}
export interface VListProps<T> {
  items: T[];
  keyOf: (item: T) => string;
  render: (item: T, index: number) => ComponentChildren;
  initial: 'bottom' | { key: string; offset: number };
  apiRef?: { current: VListApi | null };
  onViewport?: (v: VListViewport) => void;
  /** Rows for which this returns true are date headers: plain in-flow day dividers (not scroll anchors). */
  isHeader?: (item: T) => boolean;
  class?: string;
  label?: string;
}

/** Distance from the bottom (px) within which the list counts as stuck to it. */
const STUCK_PX = 4;
/** Distance within which the "jump to bottom" button is hidden. */
const AT_BOTTOM_PX = 48;
/** Rows that glide when the bottom-stuck list changes: only the ones nearest the bottom. */
const GLIDE_ROWS = 40;
/** Viewport height changes up to this size (the composer growing a line, not the on-screen keyboard) glide as well. */
const GLIDE_VH_MAX = 160;
/** A wheel / momentum scroll counts as running this long after its last scroll event. */
const SCROLLING_MS = 150;
/** A scroll event this soon after user input counts as the user's, whatever the layout did. */
const INPUT_MS = 400;
/** The floating day pill fades out this long after the last user scroll event. */
const FLOAT_MS = 1000;

/**
 * Chromium / Firefox anchor natively. WebKit is treated as not anchoring even where it reports the property: measured in a WebKit build that
 * answers `CSS.supports('overflow-anchor', 'auto')` true, scrolling up through estimated rows still shifted the content by up to 290 px per
 * frame (Chromium: none), so the list does the job itself there (and the CSS turns the browser's off: `.vl[data-noanchor]`).
 */
const nativeAnchoring = (): boolean =>
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto') && !(typeof navigator !== 'undefined' && /^Apple/.test(navigator.vendor));

interface S {
  stuck: boolean;
  /** An explicit position (initial unread divider, scrollToKey): placed once the row exists, re-placed for two frames while the rows around it settle. */
  target: { key: string; offset: number; frames: number } | null;
  /** scrollTop we wrote ourselves: the scroll event it causes is not a user scroll. */
  expect: number | null;
  anchorKey: string | null;
  anchorOff: number;
  /** offsetTop of the anchor row when it was recorded: the layout shift since then = the correction in browsers without native anchoring. */
  anchorTop: number;
  lastScroll: number;
  /** A smooth scroll to the bottom is running: the list is still "stuck" although it is not at the bottom yet. */
  smooth: boolean;
  rows: HTMLElement[];
  ft: ReturnType<typeof setTimeout> | undefined;
  rowMap: Map<string, HTMLElement>;
  index: Map<string, number>;
  vh: number;
  glideItems: unknown;
  glideVh: number;
  /** scrollHeight at our last write / scroll event: a scroll event with a different one was caused by layout, not by the user. */
  sh: number;
  /** Last wheel / touch / key / pointer input on the list. */
  input: number;
  /** scrollTop at the previous scroll event: an event that moved nothing (a height change alone) is not a user scroll. */
  st: number;
}

export function VirtualList<T>(props: VListProps<T>) {
  const { items, keyOf, render } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const sref = useRef<S | null>(null);
  if (!sref.current) {
    const init = props.initial;
    sref.current = {
      stuck: init === 'bottom',
      target: init === 'bottom' ? null : { key: init.key, offset: init.offset, frames: 0 },
      expect: null,
      anchorKey: null,
      anchorOff: 0,
      anchorTop: 0,
      lastScroll: 0,
      smooth: false,
      rows: [],
      ft: undefined,
      rowMap: new Map(),
      index: new Map(),
      vh: 0,
      glideItems: null,
      glideVh: 0,
      sh: 0,
      input: 0,
      st: 0,
    };
  }
  const s = sref.current;
  const floatEl = useRef<HTMLDivElement>(null);
  const flip = useRef<ReturnType<typeof createFlip> | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const write = (el: HTMLElement, top: number): void => {
    if (Math.abs(el.scrollTop - top) < 0.5) return;
    el.scrollTop = top;
    s.expect = s.st = el.scrollTop; // the browser clamps: remember what it kept
    s.sh = el.scrollHeight;
  };
  const pin = (el: HTMLElement): void => write(el, Math.max(0, el.scrollHeight - el.clientHeight));

  function collect(el: HTMLElement): void {
    s.rows = [...el.querySelectorAll<HTMLElement>('[data-k]')];
    s.rowMap = new Map(s.rows.map((r) => [r.dataset.k!, r] as const));
    const idx = new Map<string, number>();
    const its = propsRef.current.items;
    for (let i = 0; i < its.length; i++) idx.set(propsRef.current.keyOf(its[i]!), i);
    s.index = idx;
  }

  /** Indices (into the non-header rows) of the first row that ends below `top` and of the last row that starts above `bottom`. */
  function visible(el: HTMLElement): { first: HTMLElement | null; last: HTMLElement | null } {
    const rows = s.rows.filter((r) => !r.classList.contains('vl-hdr'));
    if (!rows.length) return { first: null, last: null };
    const top = el.scrollTop;
    const bottom = top + el.clientHeight;
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid]!.offsetTop + rows[mid]!.offsetHeight > top) hi = mid;
      else lo = mid + 1;
    }
    const first = rows[lo]!;
    lo = 0;
    hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (rows[mid]!.offsetTop < bottom) lo = mid;
      else hi = mid - 1;
    }
    return { first, last: rows[lo]! };
  }

  function viewport(el: HTMLElement): VListViewport {
    const { first, last } = visible(el);
    const f = first ? (s.index.get(first.dataset.k!) ?? 0) : 0;
    const l = last ? (s.index.get(last.dataset.k!) ?? f) : f;
    return { atBottom: el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX, first: f, last: l, scrollTop: el.scrollTop, gap: Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight) };
  }

  /** User scroll: ONE pill that stays on and swaps its text; it shows the day of the last header at / above the top edge (binary search over the live header list), hidden only above the first separator. */
  function float(el: HTMLElement): void {
    const f = floatEl.current!;
    const hs = el.getElementsByClassName('vl-hdr') as HTMLCollectionOf<HTMLElement>;
    const top = el.scrollTop;
    let lo = 0;
    let hi = hs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (hs[mid]!.offsetTop <= top + 1) lo = mid;
      else hi = mid - 1;
    }
    const h = hs[lo];
    const on = !!h && h.offsetTop <= top + 1 && el.scrollHeight > el.clientHeight + 1;
    if (on && f.textContent !== h.textContent) f.textContent = h.textContent;
    f.classList.toggle('on', on);
    clearTimeout(s.ft);
    s.ft = setTimeout(() => f.classList.remove('on'), FLOAT_MS);
  }

  function recordAnchor(el: HTMLElement): void {
    const { first } = visible(el);
    if (first) {
      s.anchorKey = first.dataset.k!;
      s.anchorOff = first.offsetTop - el.scrollTop;
      s.anchorTop = first.offsetTop;
    } else s.anchorKey = null;
  }

  /** Keep the anchor row where it was: only fixes what the browser did not fix itself. */
  function compensate(el: HTMLElement): void {
    const row = s.anchorKey !== null ? s.rowMap.get(s.anchorKey) : undefined;
    if (!row) return;
    const running = performance.now() - s.lastScroll < SCROLLING_MS;
    if (running && nativeAnchoring() && el.scrollTop > 2) return; // the browser anchors; a write now would fight the gesture
    // native anchoring already moved scrollTop: what is left is the difference to the recorded screen offset. Without it the correction is the
    // layout shift of the anchor row itself: independent of scrollTop, so a scroll the list has not seen yet (the scroll event is dispatched
    // after the layout / scroll position moved) is never rewound by a stale screen offset.
    const diff = nativeAnchoring() ? row.offsetTop - el.scrollTop - s.anchorOff : row.offsetTop - s.anchorTop;
    if (Math.abs(diff) >= 1) write(el, el.scrollTop + diff);
  }

  function place(el: HTMLElement): boolean {
    const t = s.target;
    if (!t) return false;
    const row = s.rowMap.get(t.key);
    if (!row) return false;
    write(el, Math.max(0, row.offsetTop - t.offset));
    s.stuck = false;
    return true;
  }

  /** Position after something changed (a commit, a resize): the single place that moves the list. */
  function settle(el: HTMLElement): void {
    if (s.target) {
      if (!place(el)) return;
    } else if (s.stuck) pin(el);
    else compensate(el);
    if (!s.stuck) recordAnchor(el);
  }

  // ---- after every commit ----
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    collect(el);
    settle(el);
    if (s.target && s.rowMap.has(s.target.key)) {
      // the rows around an explicit target settle over the next frames: re-place it twice unless the user moved the list
      const t = s.target;
      const again = () => {
        if (s.target !== t) return;
        if (++t.frames > 2) {
          s.target = null;
          return;
        }
        place(el);
        requestAnimationFrame(again);
      };
      requestAnimationFrame(again);
    }
    // glide: when the list is stuck to the bottom and rows were appended or the viewport changed a little (the composer grew), the rows that
    // moved slide from their old place (FLIP, transform only; nothing when the user prefers reduced motion).
    flip.current ??= createFlip({ durationMs: 200, reduced: reducedMotion, top: (r) => r.offsetTop - el.scrollTop });
    const rowsNow = s.rows.slice(-GLIDE_ROWS).map((r) => ({ id: r.dataset.k!, el: r }));
    const vh = el.clientHeight;
    const vhd = Math.abs(vh - s.glideVh);
    if (s.glideItems !== null && s.stuck && (s.glideItems !== items || (vhd >= 1 && vhd <= GLIDE_VH_MAX))) flip.current.play(rowsNow);
    else flip.current.snapshot(rowsNow);
    s.glideItems = items;
    s.glideVh = vh;
    s.vh = vh;
    propsRef.current.onViewport?.(viewport(el));
  });

  // ---- scrolling ----
  useEffect(() => {
    const el = scroller.current!;
    const onScroll = () => {
      s.lastScroll = performance.now();
      const layout = el.scrollHeight !== s.sh && s.lastScroll - s.input > INPUT_MS; // the content changed and nobody was scrolling: not a user scroll
      const moved = el.scrollTop !== s.st; // momentum scrolling keeps changing scrollHeight (content-visibility rows) long after the last input: it still moves scrollTop
      if (s.expect !== null && Math.abs(el.scrollTop - s.expect) < 1) {
        s.expect = null; // our own write
      } else if (s.stuck && !s.smooth && !s.target && layout) {
        // not ours and not the user's: the content grew / shrank (image, content-visibility estimate) and the browser moved scrollTop (anchoring,
        // clamping). Staying stuck is the point: put the bottom edge back instead of letting it count as "scrolled away".
        s.expect = null;
        pin(el);
      } else {
        s.expect = null;
        s.target = null; // the user took over
        if (!s.smooth) s.stuck = el.scrollHeight - el.scrollTop - el.clientHeight < STUCK_PX;
        recordAnchor(el);
        if (floatEl.current && moved) float(el); // the pill follows scrolling (not a height change alone)
      }
      s.sh = el.scrollHeight;
      s.st = el.scrollTop;
      propsRef.current.onViewport?.(viewport(el));
    };
    const onInput = () => {
      s.input = performance.now();
    };
    const inputs = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'] as const;
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const n of inputs) el.addEventListener(n, onInput, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const n of inputs) el.removeEventListener(n, onInput);
      clearTimeout(s.ft);
    };
  }, []);

  // ---- later size changes (images, fonts, rows rendered by content-visibility, the keyboard): no state, only a scroll correction ----
  useEffect(() => {
    const el = scroller.current!;
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        settle(el);
        s.vh = el.clientHeight;
        propsRef.current.onViewport?.(viewport(el));
      });
    });
    ro.observe(el);
    const inner = el.firstElementChild;
    if (inner) ro.observe(inner);
    // things the observers can miss: an image that finished loading, a web font, rotation / the on-screen keyboard (visual viewport)
    const kick = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        settle(el);
        propsRef.current.onViewport?.(viewport(el));
      });
    };
    el.addEventListener('load', kick, true);
    window.addEventListener('resize', kick);
    window.addEventListener('orientationchange', kick);
    window.visualViewport?.addEventListener('resize', kick);
    void document.fonts?.ready.then(kick);
    return () => {
      el.removeEventListener('load', kick, true);
      window.removeEventListener('resize', kick);
      window.removeEventListener('orientationchange', kick);
      window.visualViewport?.removeEventListener('resize', kick);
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
        s.target = null;
        s.stuck = true;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (smooth && !reducedMotion() && dist < s.vh * 4 && 'scrollBehavior' in document.documentElement.style) {
          s.smooth = true;
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          // rows below are still being laid out while the animation runs: land exactly once it has stopped
          let done = false;
          const land = () => {
            if (done) return;
            done = true;
            el.removeEventListener('scrollend', land);
            clearTimeout(timer);
            s.smooth = false;
            s.stuck = true;
            pin(el);
          };
          const timer = setTimeout(land, 700);
          el.addEventListener('scrollend', land);
          return;
        }
        pin(el);
        propsRef.current.onViewport?.(viewport(el));
      },
      scrollToKey(key, offset = 0) {
        const el = scroller.current;
        if (!el) return;
        s.stuck = false;
        s.target = { key, offset, frames: 0 };
        collect(el);
        place(el);
        let n = 0;
        const t = s.target;
        const again = () => {
          if (s.target !== t) return;
          if (++n > 2) {
            s.target = null;
            return;
          }
          place(el);
          requestAnimationFrame(again);
        };
        requestAnimationFrame(again);
      },
    };
    if (props.apiRef) props.apiRef.current = api;
    return () => {
      if (props.apiRef) props.apiRef.current = null;
    };
  }, []);

  // ---- render: one wrapper per day, each starting with its date divider ----
  const isHeader = props.isHeader;
  const days: { key: string; rows: ComponentChildren[] }[] = [{ key: '_', rows: [] }];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const k = keyOf(it);
    const hdr = !!isHeader?.(it);
    if (hdr && days[days.length - 1]!.rows.length) days.push({ key: k, rows: [] });
    else if (hdr) days[days.length - 1]!.key = k;
    days[days.length - 1]!.rows.push(
      <div key={k} data-k={k} class={hdr ? 'vl-row vl-hdr' : 'vl-row'} role="listitem">
        {render(it, i)}
      </div>,
    );
  }
  return (
    <>
      <div class={`vl ${props.class ?? ''}`} ref={scroller} role="list" aria-label={props.label} data-noanchor={nativeAnchoring() ? undefined : ''}>
        <div class="vl-inner">
          {days.map((d) => (
            <div key={d.key} class="vl-day">
              {d.rows}
            </div>
          ))}
        </div>
      </div>
      {isHeader && <div class="vl-float" ref={floatEl} aria-hidden="true" />}
    </>
  );
}
