import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTabSwipe, snapshotRows } from './tabSlide';

const ev = (type: string, x: number, y: number, t: number, o: Record<string, unknown> = {}): Event => {
  const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }, o);
  Object.defineProperty(e, 'timeStamp', { value: t });
  return e;
};

const mkList = () => {
  const ul = document.createElement('ul');
  ul.className = 'rows';
  ul.innerHTML = '<li data-id="a"><a class="row" id="r1" href="#"><span data-testid="x">A</span></a></li><li data-id="b"><a class="row" href="#">B</a></li>';
  document.body.appendChild(ul);
  return ul;
};
afterEach(() => {
  document.body.innerHTML = '';
});

describe('swipe on the chat list changes the tab', () => {
  it('a quick horizontal drag: left = next, right = previous', () => {
    const ul = mkList();
    const go = vi.fn();
    attachTabSwipe(ul, go);
    ul.dispatchEvent(ev('pointerdown', 200, 100, 0));
    ul.dispatchEvent(ev('pointerup', 100, 110, 200));
    expect(go).toHaveBeenLastCalledWith(1);
    ul.dispatchEvent(ev('pointerdown', 100, 100, 1000));
    ul.dispatchEvent(ev('pointerup', 200, 95, 1200));
    expect(go).toHaveBeenLastCalledWith(-1);
    expect(go).toHaveBeenCalledTimes(2);
  });
  it('ignores mouse, vertical or short drags, slow ones (a long press) and a pinned row being dragged', () => {
    const ul = mkList();
    const go = vi.fn();
    attachTabSwipe(ul, go);
    const drag = (x1: number, y1: number, ms: number, o: Record<string, unknown> = {}) => {
      ul.dispatchEvent(ev('pointerdown', 200, 100, 0, o));
      ul.dispatchEvent(ev('pointerup', x1, y1, ms, o));
    };
    drag(100, 100, 100, { pointerType: 'mouse' });
    drag(120, 100, 100); // 80 px left: a real swipe
    expect(go).toHaveBeenCalledTimes(1);
    go.mockClear();
    drag(190, 100, 100); // too short
    drag(100, 300, 100); // mostly vertical
    drag(100, 100, 900); // a slow drag is a long press, not a swipe
    ul.classList.add('reordering');
    drag(100, 100, 100);
    expect(go).not.toHaveBeenCalled();
  });
  it('the click that may follow a swipe does not open a row; detach removes the listeners', () => {
    const ul = mkList();
    const go = vi.fn();
    const off = attachTabSwipe(ul, go);
    const open = vi.fn();
    ul.addEventListener('click', open);
    ul.dispatchEvent(ev('pointerdown', 200, 100, 0));
    ul.dispatchEvent(ev('pointerup', 100, 100, 100));
    ul.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(open).not.toHaveBeenCalled();
    off();
    ul.dispatchEvent(ev('pointerdown', 200, 100, 0));
    ul.dispatchEvent(ev('pointerup', 100, 100, 100));
    expect(go).toHaveBeenCalledTimes(1);
  });
});

describe('snapshotRows (the old list leaving)', () => {
  it('is an inert, hidden copy without ids, test ids or data-id, and the live list is untouched', () => {
    const ul = mkList();
    const g = snapshotRows(ul);
    expect(g.getAttribute('aria-hidden')).toBe('true');
    expect(g.hasAttribute('inert')).toBe(true);
    expect(g.querySelectorAll('li').length).toBe(2);
    expect(g.querySelector('[id], [data-testid], [data-id]')).toBeNull();
    expect([...g.querySelectorAll('a')].every((a) => a.getAttribute('tabindex') === '-1')).toBe(true);
    expect(ul.querySelector('#r1')).not.toBeNull();
  });
});
