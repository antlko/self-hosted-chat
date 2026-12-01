import { act, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualList, type VListApi, type VListViewport } from './VirtualList';

/** jsdom has no layout: every row is 100 px tall at index * 100, the scroller is 500 px high and as tall as its rows, scrollTop is a plain number. */
const ROW = 100;
const clientH = 500;
const items = Array.from({ length: 200 }, (_, i) => ({ k: `r${i}`, hdr: i % 50 === 0 }));
let restore: (() => void)[] = [];

beforeEach(() => {
  const def = (proto: object, name: string, get: (this: HTMLElement) => number) => {
    const old = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, get });
    restore.push(() => (old ? Object.defineProperty(proto, name, old) : delete (proto as Record<string, unknown>)[name]));
  };
  const idx = (el: HTMLElement) => Number(el.dataset.k?.slice(1));
  def(HTMLElement.prototype, 'offsetTop', function () { return el(this) ? idx(this) * ROW : 0; });
  def(HTMLElement.prototype, 'offsetHeight', function () { return el(this) ? ROW : 0; });
  def(Element.prototype, 'clientHeight', function () { return this.classList.contains('vl') ? clientH : 0; });
  def(Element.prototype, 'scrollHeight', function () { return this.classList.contains('vl') ? items.length * ROW : 0; });
  function el(e: HTMLElement) { return e.dataset.k !== undefined; }
});
afterEach(() => {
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
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(Math.max(0, v), items.length * ROW - clientH); writes++; } });
  restore.push(() => (old ? Object.defineProperty(Element.prototype, 'scrollTop', old) : undefined));
  const r = render(ui(items));
  const el = r.container.querySelector<HTMLElement>('.vl')!;
  await tick();
  return { r, el, api, top: () => top, writes: () => writes, renders: () => renders, ui, scrollEvent: async (v: number) => { top = v; el.dispatchEvent(new Event('scroll')); await tick(); } };
}

describe('VirtualList (plain list: every item in the DOM, scroll position only written, never measured into state)', () => {
  it('renders every item, one wrapper per day with a sticky header row first', async () => {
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
});
