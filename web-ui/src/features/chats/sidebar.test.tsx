import { fireEvent, render, screen } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Resizer } from './Resizer';
import { SIDEBAR_DEFAULT, SIDEBAR_KEY, clampWidth, loadWidth } from './sidebarWidth';

describe('sidebar width', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
  });
  it('clamps to 260-480', () => {
    expect(clampWidth(100)).toBe(260);
    expect(clampWidth(900)).toBe(480);
    expect(clampWidth(333.4)).toBe(333);
    expect(clampWidth(NaN)).toBe(SIDEBAR_DEFAULT);
  });
  it('loads the persisted value, clamped, and survives a broken storage', () => {
    localStorage.setItem(SIDEBAR_KEY, '999');
    expect(loadWidth()).toBe(480);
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
  it('drags with pointer events, clamps and persists', () => {
    const { target, sep } = setup();
    target.style.setProperty('--sidebar-w', '340px');
    fireEvent.pointerDown(sep, { clientX: 340, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientX: 400, pointerId: 1 });
    expect(w(target)).toBe('400px');
    fireEvent.pointerMove(sep, { clientX: 2000, pointerId: 1 });
    expect(w(target)).toBe('480px');
    fireEvent.pointerUp(sep, { clientX: 2000, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_KEY)).toBe('480');
  });
  it('double click resets, arrows and Home/End resize', () => {
    const { target, sep } = setup();
    fireEvent.keyDown(sep, { key: 'End' });
    expect(w(target)).toBe('480px');
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(w(target)).toBe('464px');
    fireEvent.keyDown(sep, { key: 'Home' });
    expect(w(target)).toBe('260px');
    fireEvent.dblClick(sep);
    expect(w(target)).toBe('340px');
    expect(localStorage.getItem(SIDEBAR_KEY)).toBe('340');
  });
});
