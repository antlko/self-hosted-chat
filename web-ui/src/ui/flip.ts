/**
 * FLIP for a keyed list: call `snapshot()` before the DOM updates and `play()` after. Only `transform` is animated.
 * Reads are batched (one pass), writes are batched (one pass), one forced reflow in between.
 */
export interface FlipItem {
  id: string;
  el: HTMLElement;
}
export interface FlipOpts {
  durationMs?: number;
  reduced?: () => boolean;
  /** Reads the vertical position of an element (default: offsetTop). Injectable for tests (no layout in jsdom). */
  top?: (el: HTMLElement) => number;
}

export function createFlip(opts: FlipOpts = {}) {
  const dur = opts.durationMs ?? 220;
  const top = opts.top ?? ((el: HTMLElement) => el.offsetTop);
  let before = new Map<string, number>();
  return {
    /** Remember current positions. */
    snapshot(items: FlipItem[]): void {
      const m = new Map<string, number>();
      for (const it of items) m.set(it.id, top(it.el));
      before = m;
    },
    /** Animate every element whose position changed. Returns the ids that were animated. */
    play(items: FlipItem[]): string[] {
      const moved: { el: HTMLElement; dy: number; id: string }[] = [];
      const reduced = opts.reduced ? opts.reduced() : false;
      for (const it of items) {
        const b = before.get(it.id);
        if (b === undefined) continue;
        const dy = b - top(it.el);
        if (Math.abs(dy) > 1) moved.push({ el: it.el, dy, id: it.id });
      }
      before = new Map(items.map((it) => [it.id, top(it.el)]));
      if (!moved.length || reduced) return [];
      for (const m of moved) {
        m.el.style.transition = 'none';
        m.el.style.transform = `translateY(${m.dy}px)`;
        m.el.style.willChange = 'transform';
      }
      void moved[0]!.el.offsetHeight; // single reflow
      for (const m of moved) {
        m.el.style.transition = `transform ${dur}ms cubic-bezier(.2,.8,.2,1)`;
        m.el.style.transform = '';
        const done = () => {
          m.el.style.transition = '';
          m.el.style.willChange = '';
        };
        m.el.addEventListener('transitionend', done, { once: true });
        setTimeout(done, dur + 80);
      }
      return moved.map((m) => m.id);
    },
  };
}
