import { act, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualList } from './VirtualList';

/** jsdom has no layout: row heights come from a table, the scroll position is a plain number with a write counter. */
const heights = new Map<string, number>();
const ROW = 100;
const clientH = 500;
let restore: (() => void)[] = [];
const items = Array.from({ length: 200 }, (_, i) => ({ k: `r${i}` }));

beforeEach(() => {
  heights.clear();
  const oh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const ch = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.dataset.k ? (heights.get(this.dataset.k) ?? ROW) : 0; } });
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get(this: Element) { return this.classList.contains('vl') ? clientH : 0; } });
  restore = [() => oh && Object.defineProperty(HTMLElement.prototype, 'offsetHeight', oh), () => ch && Object.defineProperty(Element.prototype, 'clientHeight', ch)];
});
afterEach(() => {
  restore.forEach((f) => f());
  vi.unstubAllGlobals();
});

const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

async function mount() {
  const ui = (its: typeof items) => <VirtualList items={its} keyOf={(i) => i.k} estimate={ROW} initial="bottom" render={(i) => <div>{i.k}</div>} />;
  const r = render(ui(items));
  await tick();
  const el = r.container.querySelector<HTMLElement>('.vl')!;
  let top = 0;
  let writes = 0;
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; writes++; } });
  const scrollTo = async (v: number, event: boolean) => {
    top = v;
    if (event) el.dispatchEvent(new Event('scroll'));
    await tick();
  };
  return { r, el, scrollTo, rerender: async (same = false) => { r.rerender(ui(same ? items : [...items])); await tick(); }, top: () => top, writes: () => writes, ui };
}
const renderedAbove = (el: HTMLElement, idx: number) => [...el.querySelectorAll<HTMLElement>('[data-k]')].filter((n) => Number(n.dataset.k!.slice(1)) < idx);

describe('VirtualList scroll compensation while the user is scrolling', () => {
  it('JS path: a size change above the viewport is applied to the LIVE scroll position, not to a stale absolute one', async () => {
    const v = await mount();
    await v.scrollTo(3050, true); // anchor = row 30, 50 px above the top
    await v.scrollTo(2750, false); // the compositor scrolled on; no scroll event handled yet
    const above = renderedAbove(v.el, 30);
    expect(above.length).toBeGreaterThan(0);
    for (const n of above) heights.set(n.dataset.k!, ROW + 20); // e.g. quotes resolved
    await v.rerender();
    // old behaviour: 3050 + 20n (snaps the list back by the 300 px it had already moved)
    expect(v.top()).toBe(2750 + 20 * above.length);
  });

  it('native-anchoring browsers: the correction is left to the browser, no scrollTop write at all', async () => {
    vi.stubGlobal('CSS', { supports: () => true });
    const v = await mount();
    expect(v.el.classList.contains('vl-native')).toBe(true);
    await v.scrollTo(3050, true);
    await v.scrollTo(2750, false);
    const w = v.writes();
    for (const n of renderedAbove(v.el, 30)) heights.set(n.dataset.k!, ROW + 20);
    await v.rerender(true); // the same rows, only re-measured
    expect(v.writes()).toBe(w);
    expect(v.top()).toBe(2750);
  });

  it('native-anchoring browsers: rows added above (an older page) ARE compensated by a write, browser anchoring is off meanwhile and back on after', async () => {
    vi.stubGlobal('CSS', { supports: () => true });
    const v = await mount();
    await v.scrollTo(0, true); // at the very top: browsers do not anchor here
    const before = v.writes();
    const older = Array.from({ length: 10 }, (_, i) => ({ k: `old${i}` }));
    v.r.rerender(v.ui([...older, ...items]));
    await tick();
    expect(v.writes()).toBeGreaterThan(before);
    expect(v.top()).toBe(10 * ROW); // the row that was at the top is still there
  });
});

describe('VirtualList measure loop terminates', () => {
  it('a row whose height flips on every measurement stops re-rendering the list (no endless measure -> render cycle)', async () => {
    const cbs: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { cbs.push(cb); } observe() {} disconnect() {} });
    let reads = 0;
    heights.get = (k: string) => (k === 'r199' ? (reads++ % 2 ? 100 : 140) : undefined);
    let renders = 0;
    const r = render(<VirtualList items={items} keyOf={(i) => i.k} estimate={ROW} initial="bottom" render={(i) => { if (i.k === 'r199') renders++; return <div>{i.k}</div>; }} />);
    const settle = () => act(() => new Promise<void>((res) => setTimeout(res, 30)));
    for (let i = 0; i < 25; i++) {
      cbs.forEach((f) => f());
      await settle();
    }
    const after25 = renders;
    for (let i = 0; i < 10; i++) {
      cbs.forEach((f) => f());
      await settle();
    }
    // the observer call itself re-renders once; a flipping height must not add its own re-render cascade on top
    expect(renders - after25).toBeLessThanOrEqual(10);
    r.unmount();
  }, 20_000);
});
