import { act, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualList, type VListApi, type VListViewport } from './VirtualList';

/** jsdom has no layout: every row is 100 px tall at index * 100, the scroller is 500 px high and as tall as its rows, scrollTop is a plain number. */
const ROW = 100;
const clientH = 500;
const items = Array.from({ length: 200 }, (_, i) => ({ k: `r${i}`, hdr: i % 50 === 0 }));
let restore: (() => void)[] = [];
/** Extra content height (an image that finished loading below the fold of the first layout). */
let extra = 0;
/** Rows from `shiftFrom` on sit `shiftBy` px lower (a row above them grew). */
let shiftFrom = Infinity;
let shiftBy = 0;

beforeEach(() => {
  const def = (proto: object, name: string, get: (this: HTMLElement) => number) => {
    const old = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, get });
    restore.push(() => (old ? Object.defineProperty(proto, name, old) : delete (proto as Record<string, unknown>)[name]));
  };
  const idx = (el: HTMLElement) => Number(el.dataset.k?.slice(1));
  def(HTMLElement.prototype, 'offsetTop', function () { return el(this) ? idx(this) * ROW + (idx(this) >= shiftFrom ? shiftBy : 0) : 0; });
  def(HTMLElement.prototype, 'offsetHeight', function () { return el(this) ? ROW : 0; });
  def(Element.prototype, 'clientHeight', function () { return this.classList.contains('vl') ? clientH : 0; });
  def(Element.prototype, 'scrollHeight', function () { return this.classList.contains('vl') ? items.length * ROW + extra : 0; });
  function el(e: HTMLElement) { return e.dataset.k !== undefined; }
});
afterEach(() => {
  extra = 0;
  shiftFrom = Infinity;
  shiftBy = 0;
  restore.forEach((f) => f());
  restore = [];
  vi.unstubAllGlobals();
});

const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

async function mount(initial: 'bottom' | { key: string; offset: number } = 'bottom', onViewport?: (v: VListViewport) => void) {
  const api: { current: VListApi | null } = { current: null };
  let renders = 0;
  const ui = (its: typeof items) => (
    <VirtualList
      items={its}
      keyOf={(i) => i.k}
      initial={initial}
      apiRef={api}
      onViewport={onViewport}
      isHeader={(i) => i.hdr}
      render={(i) => {
        renders++;
        return <div>{i.k}</div>;
      }}
    />
  );
  let top = 0;
  let writes = 0;
  const old = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(Math.max(0, v), items.length * ROW + extra - clientH); writes++; } });
  restore.push(() => (old ? Object.defineProperty(Element.prototype, 'scrollTop', old) : undefined));
  const r = render(ui(items));
  const el = r.container.querySelector<HTMLElement>('.vl')!;
  await tick();
  return { r, el, api, top: () => top, writes: () => writes, renders: () => renders, ui, scrollEvent: async (v: number) => { top = v; el.dispatchEvent(new Event('scroll')); await tick(); } };
}

describe('VirtualList (plain list: every item in the DOM, scroll position only written, never measured into state)', () => {
  it('renders every item, one wrapper per day with a date header row first', async () => {
    const v = await mount();
    expect(v.el.querySelectorAll('[data-k]').length).toBe(200);
    const days = v.el.querySelectorAll('.vl-day');
    expect(days.length).toBe(4);
    expect(days[1]!.firstElementChild!.classList.contains('vl-hdr')).toBe(true);
  });

  it('starts stuck to the bottom and reports it', async () => {
    const seen: VListViewport[] = [];
    const v = await mount('bottom', (x) => seen.push(x));
    expect(v.top()).toBe(200 * ROW - clientH);
    expect(seen.at(-1)!.atBottom).toBe(true);
    expect(seen.at(-1)!.last).toBe(199);
  });

  it('an explicit initial target is placed at its offset below the top', async () => {
    const v = await mount({ key: 'r120', offset: 48 });
    expect(v.top()).toBe(120 * ROW - 48);
    expect(v.api.current!.isAtBottom()).toBe(false);
  });

  it('scrollToKey moves there and scrollToBottom comes back', async () => {
    const v = await mount();
    v.api.current!.scrollToKey('r10', 96);
    expect(v.top()).toBe(10 * ROW - 96);
    v.api.current!.scrollToBottom();
    expect(v.top()).toBe(200 * ROW - clientH);
    expect(v.api.current!.isAtBottom()).toBe(true);
  });

  it('a user scroll away from the bottom un-sticks the list; new items then do not pull it down', async () => {
    const v = await mount();
    await v.scrollEvent(3000);
    expect(v.api.current!.isAtBottom()).toBe(false);
    const w = v.writes();
    v.r.rerender(v.ui([...items]));
    await tick();
    expect(v.top()).toBe(3000);
    expect(v.writes()).toBe(w);
  });

  it('re-pins to the bottom when content grows later (image load) while stuck; never once the user scrolled away', async () => {
    const cbs: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { cbs.push(cb); } observe() {} disconnect() {} });
    const v = await mount();
    expect(v.top()).toBe(200 * ROW - clientH);
    extra = 300; // an image grew the last rows
    cbs.forEach((f) => f());
    await tick();
    expect(v.top()).toBe(200 * ROW + 300 - clientH);
    extra = 500; // viewport / font change reported through a window resize
    window.dispatchEvent(new Event('resize'));
    await tick();
    expect(v.top()).toBe(200 * ROW + 500 - clientH);
    await v.scrollEvent(3000); // the user leaves the bottom
    extra = 900;
    cbs.forEach((f) => f());
    window.dispatchEvent(new Event('resize'));
    await tick();
    expect(v.top()).toBe(3000);
  });

  it('without native anchoring a layout shift above the anchor is corrected by the shift itself: a scroll the list has not seen yet is not rewound', async () => {
    const cbs: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { cbs.push(cb); } observe() {} disconnect() {} });
    const v = await mount();
    await v.scrollEvent(3000); // anchor recorded here: row r30 at the top
    expect(v.el.hasAttribute('data-noanchor')).toBe(true);
    // momentum moved the list on (scrollTop already 5000) but its scroll event has not been dispatched yet; then a row above the viewport grew
    shiftFrom = 30;
    shiftBy = 60;
    let wrote: number | null = null;
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: () => 5000, set: (x: number) => { wrote = x; } });
    cbs.forEach((f) => f());
    await tick();
    expect(wrote).toBe(5060); // old behaviour (stale screen offset): 3060, a 2000 px jump back
  });

  it('a scroll event caused by layout (content height changed, no user input) does not un-stick the list', async () => {
    const v = await mount();
    extra = 400;
    await v.scrollEvent(200 * ROW - clientH - 200); // e.g. scroll anchoring moved scrollTop after the content grew
    expect(v.api.current!.isAtBottom()).toBe(true);
    expect(v.top()).toBe(200 * ROW + 400 - clientH);
  });

  it('resize observer calls never re-render rows (nothing measured into state): a flipping layout cannot spin the list', async () => {
    const cbs: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { cbs.push(cb); } observe() {} disconnect() {} });
    const v = await mount();
    const before = v.renders();
    for (let i = 0; i < 200; i++) {
      cbs.forEach((f) => f());
      if (i % 20 === 0) await tick();
    }
    await tick();
    expect(v.renders()).toBe(before);
  });

  describe('floating day pill (only while the user scrolls)', () => {
    afterEach(() => vi.useRealTimers());
    const pill = (v: { el: HTMLElement }) => v.el.parentElement!.querySelector<HTMLElement>('.vl-float')!;
    const scrollTo = (v: { el: HTMLElement }, y: number) => {
      v.el.scrollTop = y;
      v.el.dispatchEvent(new Event('scroll'));
    };

    it('is aria-hidden, a sibling of the scroller, and hidden until the user scrolls (opening / own writes do not show it)', async () => {
      const v = await mount({ key: 'r120', offset: 48 });
      expect(pill(v).getAttribute('aria-hidden')).toBe('true');
      expect(pill(v).classList.contains('on')).toBe(false);
    });

    it('appears on a user scroll with the day of the topmost header, fades FLOAT_MS after the last scroll event, a new scroll restarts the timer', async () => {
      const v = await mount();
      vi.useFakeTimers();
      scrollTo(v, 3000); // day r0, its separator (r0) is long gone
      expect(pill(v).classList.contains('on')).toBe(true);
      expect(pill(v).textContent).toBe('r0');
      vi.advanceTimersByTime(900);
      scrollTo(v, 5200); // day r50 now
      expect(pill(v).textContent).toBe('r50');
      vi.advanceTimersByTime(900);
      expect(pill(v).classList.contains('on')).toBe(true); // the second scroll cancelled the first timer
      vi.advanceTimersByTime(150);
      expect(pill(v).classList.contains('on')).toBe(false);
    });

    it('crossing a day boundary while scrolling keeps ONE pill on and only swaps its text (no off / on flip, so no fade blink)', async () => {
      const v = await mount();
      vi.useFakeTimers();
      const calls: boolean[] = [];
      const orig = pill(v).classList.toggle.bind(pill(v).classList);
      vi.spyOn(pill(v).classList, 'toggle').mockImplementation((c: string, force?: boolean) => {
        calls.push(!!force);
        return orig(c, force);
      });
      // the r50 separator (5000..5100) reaches the top edge and slides out underneath the pill: a few px of double draw, never a blink
      for (const y of [4900, 4990, 5001, 5050, 5100, 5300]) scrollTo(v, y);
      expect(calls.every(Boolean)).toBe(true);
      expect(pill(v).textContent).toBe('r50');
      scrollTo(v, 4990);
      expect(pill(v).textContent).toBe('r0');
      expect(pill(v).classList.contains('on')).toBe(true);
    });

    it('is hidden only above the first day separator (nothing to name yet)', async () => {
      const v = await mount();
      v.r.rerender(v.ui(items.slice(1))); // the first header is now r50
      await tick();
      vi.useFakeTimers();
      scrollTo(v, 100);
      expect(pill(v).classList.contains('on')).toBe(false);
      scrollTo(v, 5000);
      expect(pill(v).classList.contains('on')).toBe(true);
    });

    it('a scroll event that moved nothing (an image loaded, content height changed) does not show it', async () => {
      const v = await mount({ key: 'r120', offset: 48 });
      vi.useFakeTimers();
      vi.advanceTimersByTime(1000); // fake clocks start at 0: input is 'long ago'
      extra = 400;
      v.el.dispatchEvent(new Event('scroll')); // same scrollTop
      expect(pill(v).classList.contains('on')).toBe(false);
    });

    it('touch momentum: scrollHeight keeps changing (content-visibility rows) long after the last touch, the pill still follows', async () => {
      const v = await mount({ key: 'r120', offset: 48 });
      vi.useFakeTimers();
      v.el.dispatchEvent(new Event('touchend'));
      vi.advanceTimersByTime(1000); // momentum outlives the input window
      extra = 100;
      scrollTo(v, 3000);
      expect(pill(v).classList.contains('on')).toBe(true);
      extra = 250;
      scrollTo(v, 5200);
      expect(pill(v).textContent).toBe('r50');
      expect(pill(v).classList.contains('on')).toBe(true);
    });

    it('chat switch (remount by key) starts with a clean, hidden pill and cancels the timer', async () => {
      const v = await mount();
      vi.useFakeTimers();
      const old = pill(v);
      scrollTo(v, 3000);
      expect(old.classList.contains('on')).toBe(true);
      v.r.unmount();
      vi.advanceTimersByTime(1500);
      expect(old.classList.contains('on')).toBe(true); // the fade timer was cancelled with the list
      vi.useRealTimers();
      const w = await mount();
      expect(pill(w).classList.contains('on')).toBe(false);
      expect(pill(w).textContent).toBe('');
    });
  });
});
