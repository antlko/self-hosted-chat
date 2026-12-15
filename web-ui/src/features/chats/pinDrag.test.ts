import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARM_MS, attachPinDrag, holdState, type PinDrag } from './pinDrag';

const H = 72;
let ul: HTMLUListElement;
let drag: PinDrag;
let committed: string[][];
const lis = () => [...ul.children] as HTMLElement[];
const ev = (type: string, y: number, o: { x?: number; pt?: string } = {}) =>
  Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: o.x ?? 10, clientY: y, button: 0 }), { pointerId: 1, pointerType: o.pt ?? 'mouse', isPrimary: true });
const send = (type: string, y: number, o: { x?: number; pt?: string } = {}, el: Element = document.body) => el.dispatchEvent(ev(type, y, o));

function build(ids: string[], pinned: string[], reduced = true) {
  ul = document.createElement('ul');
  ul.className = 'rows';
  ids.forEach((id, i) => {
    const li = document.createElement('li');
    li.dataset.id = id;
    Object.defineProperty(li, 'offsetTop', { value: i * H });
    Object.defineProperty(li, 'offsetHeight', { value: H });
    ul.appendChild(li);
  });
  ul.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600, left: 0, right: 300, width: 300, x: 0, y: 0, toJSON() {} }) as DOMRect;
  document.body.appendChild(ul);
  committed = [];
  drag = attachPinDrag(ul, { pinned: () => pinned, commit: (o) => committed.push(o), reduced: () => reduced });
}
beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(() => {
  drag?.destroy();
  vi.useRealTimers();
});

describe('pinned rows: drag to reorder', () => {
  it('mouse: a direct drag past a neighbour swaps them; the others slide; drop commits the new order', () => {
    build(['a', 'b', 'c', 'x', 'y'], ['a', 'b', 'c']);
    const [a, b, c, x] = lis() as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    send('pointerdown', 30, {}, a);
    send('pointermove', 33); // under the slop: still a click
    expect(ul.classList.contains('reordering')).toBe(false);
    send('pointermove', 30 + 90); // 90 px down: a's top = 90, centre 126 > b's centre 108, < c's 180
    expect(ul.classList.contains('reordering')).toBe(true);
    expect(a.classList.contains('dragging')).toBe(true);
    expect(a.style.transform).toContain('translateY(90px)');
    expect(b.style.transform).toBe(`translateY(${-H}px)`);
    expect(c.style.transform).toBe('translateY(0px)');
    expect(x.style.transform).toBe(''); // not pinned: untouched
    send('pointerup', 120);
    expect(committed).toEqual([['b', 'a', 'c']]);
    expect(a.style.transform).toBe(`translateY(${H}px)`); // settled into slot 2, kept until the list re-rendered
    expect(drag.settle()).toBe(true);
    expect(lis().every((l) => l.style.transform === '')).toBe(true);
    expect(ul.classList.contains('reordering')).toBe(false);
  });

  it('the dragged row cannot leave the pinned block; dropping where it was commits nothing', () => {
    build(['a', 'b', 'c', 'x'], ['a', 'b', 'c']);
    const [a, , c] = lis() as [HTMLElement, HTMLElement, HTMLElement];
    send('pointerdown', 30, {}, a);
    send('pointermove', 600); // far below the block
    expect(a.style.transform).toContain(`translateY(${2 * H}px)`); // clamped to the last slot
    expect(c.style.transform).toBe(`translateY(${-H}px)`);
    send('pointermove', 30);
    send('pointerup', 30);
    expect(committed).toEqual([]);
    expect(lis().every((l) => l.style.transform === '')).toBe(true);
  });

  it('Escape cancels: nothing committed, rows back in place', () => {
    build(['a', 'b'], ['a', 'b']);
    const [a] = lis() as [HTMLElement];
    send('pointerdown', 30, {}, a);
    send('pointermove', 120);
    expect(a.classList.contains('dragging')).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(committed).toEqual([]);
    expect(lis().every((l) => l.style.transform === '' && !l.classList.contains('dragging'))).toBe(true);
  });

  it('a single pinned chat, or an unpinned row, never starts a drag', () => {
    build(['a', 'b'], ['a']);
    send('pointerdown', 30, {}, lis()[0]!);
    send('pointermove', 100);
    expect(ul.classList.contains('reordering')).toBe(false);
    build(['a', 'b', 'c'], ['a', 'b']);
    send('pointerdown', 2 * H + 10, {}, lis()[2]!);
    send('pointermove', 2 * H + 90);
    expect(ul.classList.contains('reordering')).toBe(false);
  });

  it('the click that ends a drag is swallowed', () => {
    build(['a', 'b'], ['a', 'b']);
    const [a] = lis() as [HTMLElement];
    const onClick = vi.fn();
    ul.addEventListener('click', onClick); // bubble phase: after the capture-phase guard
    send('pointerdown', 30, {}, a);
    send('pointermove', 120);
    send('pointerup', 120);
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('touch: a hold arms (the row lifts), then moving drags; moving before the hold is a scroll and starts nothing', () => {
    vi.useFakeTimers();
    build(['a', 'b', 'c'], ['a', 'b', 'c']);
    const [a, b] = lis() as [HTMLElement, HTMLElement];
    send('pointerdown', 30, { pt: 'touch' }, a);
    send('pointermove', 60, { pt: 'touch' }); // 30 px before the hold: a scroll
    vi.advanceTimersByTime(ARM_MS + 10);
    send('pointermove', 100, { pt: 'touch' });
    expect(ul.classList.contains('reordering')).toBe(false);
    send('pointerup', 100, { pt: 'touch' });

    send('pointerdown', 30, { pt: 'touch' }, a);
    vi.advanceTimersByTime(ARM_MS - 20);
    expect(a.classList.contains('lift')).toBe(false);
    vi.advanceTimersByTime(40);
    expect(a.classList.contains('lift')).toBe(true);
    send('pointermove', 33, { pt: 'touch' }); // under the slop after arming: still held
    expect(a.classList.contains('dragging')).toBe(false);
    send('pointermove', 110, { pt: 'touch' });
    expect(a.classList.contains('dragging')).toBe(true);
    expect(b.style.transform).toBe(`translateY(${-H}px)`);
    send('pointerup', 110, { pt: 'touch' });
    expect(committed).toEqual([['b', 'a', 'c']]);
  });

  it('animated drop (no reduced motion): commits after the settle glide; the inline styles outlive the commit until settle()', () => {
    vi.useFakeTimers();
    build(['a', 'b'], ['a', 'b'], false);
    const [a] = lis() as [HTMLElement];
    send('pointerdown', 30, {}, a);
    send('pointermove', 120);
    send('pointerup', 120);
    expect(committed).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(committed).toEqual([['b', 'a']]);
    expect(a.style.transform).not.toBe('');
    vi.advanceTimersByTime(2000); // the list never re-rendered (persist failed): styles are dropped by themselves
    expect(a.style.transform).toBe('');
  });

  it('touch: a hold released without moving asks for the row menu (contextmenu on the row) and swallows the click', () => {
    vi.useFakeTimers();
    build(['a', 'b'], ['a', 'b']);
    const [a] = lis() as [HTMLElement];
    const link = document.createElement('a');
    a.appendChild(link);
    const menu = vi.fn();
    link.addEventListener('contextmenu', menu);
    send('pointerdown', 30, { pt: 'touch' }, link);
    vi.advanceTimersByTime(ARM_MS + 10);
    expect(holdState.armed).toBe(true);
    send('pointerup', 30, { pt: 'touch' });
    expect(menu).toHaveBeenCalledTimes(1);
    expect(holdState.armed).toBe(false);
    expect(ul.classList.contains('reordering')).toBe(false);
  });
});
