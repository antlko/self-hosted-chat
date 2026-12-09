import { fireEvent, render, screen } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Resizer } from './Resizer';
import { SIDEBAR_DEFAULT, SIDEBAR_KEY, SIDEBAR_MIN, SIDEBAR_RAIL, clampWidth, loadWidth, dragWidth, maxWidth, stepWidth } from './sidebarWidth';

describe('sidebar width', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
  });
  it('clamps to 260 .. 70 % of the viewport and snaps below 150 to the rail', () => {
    expect(maxWidth(1400)).toBe(979);
    expect(maxWidth(800)).toBe(480); // the chat pane keeps 320
    expect(maxWidth(500)).toBe(260);
    expect(clampWidth(200, 1400)).toBe(260);
    expect(clampWidth(149, 1400)).toBe(SIDEBAR_RAIL);
    expect(clampWidth(150, 1400)).toBe(260);
    expect(clampWidth(5000, 1400)).toBe(979);
    expect(clampWidth(333.4, 1400)).toBe(333);
    expect(clampWidth(NaN)).toBe(SIDEBAR_DEFAULT);
  });
  it('drag hysteresis: enter the rail below 130, leave above 170, continuous otherwise', () => {
    expect(dragWidth(129, 300)).toBe(SIDEBAR_RAIL);
    expect(dragWidth(131, 300)).toBe(SIDEBAR_MIN);
    expect(dragWidth(160, SIDEBAR_RAIL)).toBe(SIDEBAR_RAIL);
    expect(dragWidth(171, SIDEBAR_RAIL)).toBe(SIDEBAR_MIN);
    expect(dragWidth(400, SIDEBAR_RAIL)).toBe(400);
  });
  it('keyboard steps cross the dead zone between rail and list', () => {
    expect(stepWidth(SIDEBAR_RAIL, 16)).toBe(SIDEBAR_MIN);
    expect(stepWidth(SIDEBAR_MIN, -16)).toBe(SIDEBAR_RAIL);
    expect(stepWidth(SIDEBAR_RAIL, -16)).toBe(SIDEBAR_RAIL);
    expect(stepWidth(340, 16)).toBe(356);
  });
  it('loads the persisted value, clamped, and survives a broken storage', () => {
    localStorage.setItem(SIDEBAR_KEY, '99999');
    expect(loadWidth()).toBe(maxWidth());
    localStorage.setItem(SIDEBAR_KEY, '80');
    expect(loadWidth()).toBe(SIDEBAR_RAIL);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadWidth()).toBe(SIDEBAR_DEFAULT);
    vi.restoreAllMocks();
  });
  const setup = () => {
    const target = document.createElement('div');
    render(<Resizer target={{ current: target }} />);
    return { target, sep: screen.getByRole('separator') };
  };
  const w = (t: HTMLElement) => t.style.getPropertyValue('--sidebar-w');
  it('drags with pointer events, clamps, snaps to the rail and persists', () => {
    const { target, sep } = setup();
    target.style.setProperty('--sidebar-w', '340px');
    fireEvent.pointerDown(sep, { clientX: 340, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientX: 400, pointerId: 1 });
    expect(w(target)).toBe('400px');
    expect(target.hasAttribute('data-rail')).toBe(false);
    fireEvent.pointerMove(sep, { clientX: 20000, pointerId: 1 });
    expect(w(target)).toBe(`${maxWidth()}px`);
    fireEvent.pointerMove(sep, { clientX: 100, pointerId: 1 });
    expect(w(target)).toBe('80px');
    expect(target.hasAttribute('data-rail')).toBe(true);
    fireEvent.pointerMove(sep, { clientX: 300, pointerId: 1 }); // 300 - 340 + 340 = 300: back to the list
    expect(w(target)).toBe('300px');
    expect(target.hasAttribute('data-rail')).toBe(false);
    fireEvent.pointerMove(sep, { clientX: 0, pointerId: 1 });
    fireEvent.pointerUp(sep, { clientX: 0, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_KEY)).toBe('80');
  });
  it('double click toggles rail/default, arrows and Home/End resize', () => {
    const { target, sep } = setup();
    fireEvent.keyDown(sep, { key: 'End' });
    expect(w(target)).toBe(`${maxWidth()}px`);
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(w(target)).toBe(`${maxWidth() - 16}px`);
    fireEvent.keyDown(sep, { key: 'Home' });
    expect(w(target)).toBe('80px');
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(w(target)).toBe('260px');
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(w(target)).toBe('80px');
    fireEvent.dblClick(sep);
    expect(w(target)).toBe('340px');
    expect(localStorage.getItem(SIDEBAR_KEY)).toBe('340');
    fireEvent.dblClick(sep);
    expect(w(target)).toBe('80px');
    expect(localStorage.getItem(SIDEBAR_KEY)).toBe('80');
  });
});
