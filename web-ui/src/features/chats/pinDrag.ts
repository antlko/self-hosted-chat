/**
 * Reordering of the pinned chats by press-and-drag (docs/UX.md "Pinned chats and chat folders"). No library: pointer events + transforms (FLIP-like).
 *
 *  - mouse: a direct drag (after 5 px); touch / pen: press and hold (ARM_MS), the row lifts, then drag. A move before the hold ends is a scroll.
 *  - only the pinned block (the first N rows of the list) takes part: the dragged row is clamped inside it.
 *  - the dragged row follows the pointer (translate + a slight scale); every other pinned row slides to its new slot (CSS transition on transform).
 *  - near the top / bottom edge of the list it scrolls by itself.
 *  - on release the row settles into its slot, then `commit(order)` persists; the inline transforms stay until the list re-rendered in the new
 *    order (`settle()` from the list's layout effect, or after SETTLE_FALLBACK_MS), so nothing flashes.
 *  - Escape / pointercancel cancels (the row glides back). prefers-reduced-motion: no sliding, no glide.
 * The DOM contract: `ul > li[data-id]`, the pinned rows first. All state is plain data; nothing renders per pointer move.
 */
export interface PinDragOpts {
  /** Ids of the pinned rows in display order (the first rows of the list). */
  pinned(): string[];
  /** The new display order of the pinned rows (called once per completed drag that changed the order). */
  commit(order: string[]): void;
  reduced(): boolean;
}
export interface PinDrag {
  destroy(): void;
  /** Called by the list after it re-rendered: drops the inline styles of a finished drag. Returns true when it did. */
  settle(): boolean;
}

export const ARM_MS = 380;
const MOUSE_SLOP = 5;
const TOUCH_SLOP = 10;
const EDGE_PX = 56;
const MAX_SCROLL_PX = 16;
const SETTLE_MS = 180;
const SETTLE_FALLBACK_MS = 1500;

interface Slot {
  id: string;
  li: HTMLElement;
  top: number; // content coordinates of the list (scroll-independent)
  h: number;
}
interface Drag {
  id: string;
  li: HTMLElement;
  pointerId: number;
  touch: boolean;
  x0: number;
  y0: number;
  scroll0: number;
  clientY: number;
  armed: boolean;
  dragging: boolean;
  timer?: ReturnType<typeof setTimeout>;
  slots: Slot[];
  from: number;
  to: number;
  raf: number;
}

export const dragClick = { until: 0 };
/** A touch hold on a pinned row has armed the drag: the row menu must not open by itself now; it opens when the finger is released without moving. */
export const holdState = { armed: false };

export function attachPinDrag(ul: HTMLElement, o: PinDragOpts): PinDrag {
  let d: Drag | null = null;
  let settling: { timer: ReturnType<typeof setTimeout>; lis: HTMLElement[] } | null = null;

  const clearStyles = (lis: Iterable<HTMLElement>): void => {
    for (const li of lis) {
      li.style.transform = '';
      li.style.transition = '';
      li.style.zIndex = '';
      li.classList.remove('dragging', 'lift', 'settling');
    }
    ul.classList.remove('reordering');
  };

  const measure = (dr: Drag): void => {
    const ids = o.pinned();
    const slots: Slot[] = [];
    for (const id of ids) {
      const li = [...ul.children].find((c) => (c as HTMLElement).dataset.id === id) as HTMLElement | undefined;
      if (!li) continue;
      // offsetTop / offsetHeight are layout values: a transform in flight (the hold's lift, a FLIP glide) does not distort them; `ul` is the offsetParent
      slots.push({ id, li, top: li.offsetTop, h: li.offsetHeight });
    }
    dr.slots = slots;
    dr.from = slots.findIndex((s) => s.id === dr.id);
    dr.to = dr.from;
  };

  /** Lays out the block for the current pointer position (writes transforms only). */
  const layout = (dr: Drag): void => {
    const { slots, from } = dr;
    if (from < 0) return;
    const me = slots[from]!;
    const blockTop = slots[0]!.top;
    const blockEnd = slots[slots.length - 1]!.top + slots[slots.length - 1]!.h;
    const dy = dr.clientY - dr.y0 + (ul.scrollTop - dr.scroll0);
    const top = Math.max(blockTop, Math.min(me.top + dy, blockEnd - me.h));
    const centre = top + me.h / 2;
    let to = 0;
    for (let j = 0; j < slots.length; j++) {
      if (j === from) continue;
      const c = slots[j]!.top + slots[j]!.h / 2;
      if (j > from ? c <= centre : c < centre) to++; // ties: the last slot is reachable when the row is clamped onto it
    }
    dr.to = to;
    const order = slots.filter((_, j) => j !== from);
    order.splice(to, 0, me);
    let y = blockTop;
    for (const s of order) {
      if (s === me) {
        s.li.style.transform = `translateY(${top - s.top}px) scale(1.02)`;
      } else {
        s.li.style.transform = `translateY(${y - s.top}px)`;
      }
      y += s.h;
    }
  };

  const stopScroll = (dr: Drag): void => {
    if (dr.raf) cancelAnimationFrame(dr.raf);
    dr.raf = 0;
  };
  const autoScroll = (dr: Drag): void => {
    stopScroll(dr);
    const step = () => {
      dr.raf = 0;
      if (d !== dr || !dr.dragging) return;
      const r = ul.getBoundingClientRect();
      let v = 0;
      if (dr.clientY < r.top + EDGE_PX) v = -Math.min(1, (r.top + EDGE_PX - dr.clientY) / EDGE_PX) * MAX_SCROLL_PX;
      else if (dr.clientY > r.bottom - EDGE_PX) v = Math.min(1, (dr.clientY - (r.bottom - EDGE_PX)) / EDGE_PX) * MAX_SCROLL_PX;
      if (!v) return;
      const before = ul.scrollTop;
      ul.scrollTop = before + v;
      if (ul.scrollTop !== before) layout(dr);
      dr.raf = requestAnimationFrame(step);
    };
    dr.raf = requestAnimationFrame(step);
  };

  const begin = (dr: Drag): void => {
    measure(dr);
    if (dr.slots.length < 2 || dr.from < 0) return void end(false);
    dr.dragging = true;
    ul.classList.add('reordering');
    dr.li.classList.remove('lift');
    dr.li.classList.add('dragging');
    dr.li.style.transition = 'none';
    try {
      ul.setPointerCapture(dr.pointerId);
    } catch {
      /* a synthetic or already released pointer */
    }
    layout(dr);
    autoScroll(dr);
  };

  const unlisten = (): void => {
    removeEventListener('pointermove', onMove, true);
    removeEventListener('pointerup', onUp, true);
    removeEventListener('pointercancel', onCancel, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('touchmove', onTouchMove, true);
  };

  /** Ends the gesture. `drop`: settle into the slot and persist; otherwise glide back / just clean up. */
  function end(drop: boolean): void {
    const dr = d;
    if (!dr) return;
    d = null;
    clearTimeout(dr.timer);
    stopScroll(dr);
    unlisten();
    try {
      ul.releasePointerCapture(dr.pointerId);
    } catch {
      /* not captured */
    }
    const wasArmed = holdState.armed;
    holdState.armed = false;
    if (!dr.dragging) {
      dr.li.classList.remove('lift');
      if (wasArmed && drop && dr.touch) {
        // released after the hold without moving: that is the long press of before: the row menu, at the finger
        dragClick.until = performance.now() + 400;
        dr.li.firstElementChild?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: dr.x0, clientY: dr.y0 }));
      }
      return;
    }
    dragClick.until = performance.now() + 150; // the click that ends this press must not open the chat
    const lis = dr.slots.map((s) => s.li);
    const changed = drop && dr.to !== dr.from;
    const ms = o.reduced() ? 0 : SETTLE_MS;
    // the final slot: the dragged row to its new place, the others stay where layout() put them
    const me = dr.slots[dr.from]!;
    const order = dr.slots.filter((_, j) => j !== dr.from);
    const target = changed ? dr.to : dr.from;
    order.splice(target, 0, me);
    let y = dr.slots[0]!.top;
    for (const s of order) {
      if (s === me) {
        me.li.style.transition = ms ? `transform ${ms}ms cubic-bezier(.2,.8,.2,1)` : 'none';
        me.li.style.transform = `translateY(${y - me.top}px)`;
      } else {
        s.li.style.transform = `translateY(${y - s.top}px)`;
      }
      y += s.h;
    }
    me.li.classList.add('settling');
    const ids = order.map((s) => s.id);
    const done = () => {
      if (!changed) {
        clearStyles(lis);
        return;
      }
      const timer = setTimeout(() => {
        settling = null;
        clearStyles(lis);
      }, SETTLE_FALLBACK_MS);
      settling = { timer, lis };
      o.commit(ids);
    };
    if (ms) setTimeout(done, ms + 20);
    else done();
  }

  function onMove(e: PointerEvent): void {
    const dr = d;
    if (!dr || e.pointerId !== dr.pointerId) return;
    dr.clientY = e.clientY;
    if (!dr.dragging) {
      const dist = Math.hypot(e.clientX - dr.x0, e.clientY - dr.y0);
      if (dr.touch) {
        if (!dr.armed) {
          if (dist > TOUCH_SLOP) end(false); // the finger moved before the hold: that is a scroll
          return;
        }
        if (dist > 4) begin(dr);
      } else if (dist > MOUSE_SLOP) begin(dr);
      return;
    }
    e.preventDefault();
    layout(dr);
    autoScroll(dr);
  }
  function onTouchMove(e: TouchEvent): void {
    if (d?.dragging || d?.armed) e.preventDefault(); // armed / dragging: the finger moves the row, the page does not scroll
  }
  function onUp(e: PointerEvent): void {
    if (d && e.pointerId === d.pointerId) end(true);
  }
  function onCancel(e: PointerEvent): void {
    if (d && e.pointerId === d.pointerId) end(false);
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && d?.dragging) {
      e.preventDefault();
      e.stopPropagation();
      end(false);
    }
  }

  const onDown = (e: PointerEvent): void => {
    if (d || settling || e.button !== 0 || !e.isPrimary) return;
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-id]');
    if (!li || li.parentElement !== ul) return;
    const pinned = o.pinned();
    const id = li.dataset.id!;
    if (pinned.length < 2 || !pinned.includes(id)) return;
    const touch = e.pointerType !== 'mouse';
    const dr: Drag = { id, li, pointerId: e.pointerId, touch, x0: e.clientX, y0: e.clientY, scroll0: ul.scrollTop, clientY: e.clientY, armed: !touch, dragging: false, slots: [], from: -1, to: -1, raf: 0 };
    d = dr;
    if (touch) {
      dr.timer = setTimeout(() => {
        if (d !== dr) return;
        dr.armed = true;
        holdState.armed = true;
        li.classList.add('lift');
        navigator.vibrate?.(10);
      }, ARM_MS);
    }
    addEventListener('pointermove', onMove, true);
    addEventListener('pointerup', onUp, true);
    addEventListener('pointercancel', onCancel, true);
    addEventListener('keydown', onKey, true);
    addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
  };
  const onClickCapture = (e: MouseEvent): void => {
    if (performance.now() < dragClick.until) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onDragStart = (e: Event): void => e.preventDefault(); // a link row would start the browser's own drag and cancel the pointer
  ul.addEventListener('pointerdown', onDown);
  ul.addEventListener('click', onClickCapture, true);
  ul.addEventListener('dragstart', onDragStart);

  return {
    destroy() {
      if (d) {
        const lis = d.slots.map((s) => s.li);
        d.li.classList.remove('lift');
        end(false);
        clearStyles(lis);
      }
      if (settling) {
        clearTimeout(settling.timer);
        clearStyles(settling.lis);
        settling = null;
      }
      ul.removeEventListener('pointerdown', onDown);
      ul.removeEventListener('click', onClickCapture, true);
      ul.removeEventListener('dragstart', onDragStart);
    },
    settle() {
      if (!settling) return false;
      clearTimeout(settling.timer);
      const lis = settling.lis;
      settling = null;
      for (const li of lis) li.style.transition = 'none'; // the new layout equals the transforms: drop them without gliding
      clearStyles(lis);
      return true;
    },
  };
}
