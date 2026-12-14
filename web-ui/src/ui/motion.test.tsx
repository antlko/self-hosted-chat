import { act, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Lazy } from './Lazy';
import { idle, intentProps, loadedModule, prefetch, prefetchIdle, reducedMotion, resetPrefetchForTests, usePresence } from './motion';

const mockReduced = (on: boolean): void => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} }));
};

function Surface({ open, exitMs = 200 }: { open: boolean; exitMs?: number }) {
  const p = usePresence(open, exitMs);
  if (!p.mounted) return <p data-testid="gone">gone</p>;
  return (
    <div data-testid="panel" data-phase={p.phase} onAnimationEnd={p.onAnimationEnd}>
      <span data-testid="child" />
    </div>
  );
}
const panel = (c: Element) => c.querySelector<HTMLElement>('[data-testid=panel]');

describe('reducedMotion', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reads prefers-reduced-motion', () => {
    mockReduced(true);
    expect(reducedMotion()).toBe(true);
    mockReduced(false);
    expect(reducedMotion()).toBe(false);
  });
  it('is false where matchMedia does not exist', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(reducedMotion()).toBe(false);
  });
});

describe('usePresence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockReduced(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts unmounted when closed, mounts in phase "enter" on open and becomes "open" when its own animation ends', () => {
    const { container, rerender } = render(<Surface open={false} />);
    expect(panel(container)).toBeNull();
    rerender(<Surface open />);
    expect(panel(container)!.dataset.phase).toBe('enter');
    fireEvent.animationEnd(container.querySelector('[data-testid=child]')!); // a child's animation does not count
    expect(panel(container)!.dataset.phase).toBe('enter');
    fireEvent.animationEnd(panel(container)!);
    expect(panel(container)!.dataset.phase).toBe('open');
  });

  it('keeps the surface through the exit and unmounts on animationend', () => {
    const { container, rerender } = render(<Surface open />);
    fireEvent.animationEnd(panel(container)!);
    rerender(<Surface open={false} />);
    expect(panel(container)!.dataset.phase).toBe('exit');
    fireEvent.animationEnd(container.querySelector('[data-testid=child]')!);
    expect(panel(container)).not.toBeNull();
    fireEvent.animationEnd(panel(container)!);
    expect(panel(container)).toBeNull();
  });

  it('unmounts after exitMs + 80 ms when no animationend ever arrives', () => {
    const { container, rerender } = render(<Surface open exitMs={200} />);
    rerender(<Surface open={false} exitMs={200} />);
    act(() => void vi.advanceTimersByTime(270));
    expect(panel(container)).not.toBeNull();
    act(() => void vi.advanceTimersByTime(20));
    expect(panel(container)).toBeNull();
  });

  it('under reduced motion the exit is the 120 ms fade: it unmounts after 120 + 80 ms, not exitMs + 80', () => {
    mockReduced(true);
    const { container, rerender } = render(<Surface open exitMs={600} />);
    rerender(<Surface open={false} exitMs={600} />);
    expect(panel(container)!.dataset.phase).toBe('exit');
    act(() => void vi.advanceTimersByTime(190));
    expect(panel(container)).not.toBeNull();
    act(() => void vi.advanceTimersByTime(20));
    expect(panel(container)).toBeNull();
    // and its animationend (the opacity fade) unmounts it at once too
    rerender(<Surface open exitMs={600} />);
    rerender(<Surface open={false} exitMs={600} />);
    fireEvent.animationEnd(panel(container)!);
    expect(panel(container)).toBeNull();
  });

  it('opening again during the exit cancels it', () => {
    const { container, rerender } = render(<Surface open />);
    rerender(<Surface open={false} />);
    act(() => void vi.advanceTimersByTime(100));
    rerender(<Surface open />);
    expect(panel(container)!.dataset.phase).toBe('enter');
    act(() => void vi.advanceTimersByTime(1000));
    expect(panel(container)).not.toBeNull();
    expect(panel(container)!.dataset.phase).toBe('open'); // the enter fallback timer
  });

  it('a surface that was never open does not "exit" on its first render', () => {
    const { container } = render(<Surface open={false} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(panel(container)).toBeNull();
  });
});

describe('prefetch', () => {
  beforeEach(() => resetPrefetchForTests());

  it('runs a loader once, remembers the module and shares the in-flight load', async () => {
    const load = vi.fn(async () => ({ v: 1 }));
    const [a, b] = await Promise.all([prefetch(load), prefetch(load)]);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
    expect(loadedModule(load)).toEqual({ v: 1 });
    await prefetch(load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a failed load resolves undefined and is retried next time', async () => {
    let n = 0;
    const load = vi.fn(async () => {
      if (++n === 1) throw new Error('offline');
      return 'ok';
    });
    expect(await prefetch(load)).toBeUndefined();
    expect(loadedModule(load)).toBeUndefined();
    expect(await prefetch(load)).toBe('ok');
  });

  it('prefetchIdle loads one chunk per idle slot, in order, and can be cancelled', async () => {
    const queue: (() => void)[] = [];
    const ids = new Map<number, () => void>();
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      queue.push(cb);
      ids.set(queue.length, cb);
      return queue.length;
    });
    vi.stubGlobal('cancelIdleCallback', (id: number) => {
      const cb = ids.get(id);
      const i = cb ? queue.indexOf(cb) : -1;
      if (i >= 0) queue.splice(i, 1);
    });
    const a = vi.fn(async () => 'a');
    const b = vi.fn(async () => 'b');
    prefetchIdle(a, b);
    expect(a).not.toHaveBeenCalled();
    queue.shift()!();
    await vi.waitFor(() => expect(queue.length).toBe(1));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    queue.shift()!();
    await vi.waitFor(() => expect(b).toHaveBeenCalledTimes(1));
    const c = vi.fn(async () => 'c');
    const cancel = prefetchIdle(c);
    cancel();
    expect(queue.length).toBe(0); // the cancelled slot is gone
    await Promise.resolve();
    expect(c).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('idle falls back to a timer where requestIdleCallback is missing', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    const fn = vi.fn();
    idle(fn);
    vi.advanceTimersByTime(250);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('intentProps warm the chunk on pointer enter / down / focus', async () => {
    const load = vi.fn(async () => 1);
    const p = intentProps(load);
    p.onPointerDown();
    p.onFocus();
    await vi.waitFor(() => expect(loadedModule(load)).toBe(1));
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('Lazy + prefetch', () => {
  beforeEach(() => resetPrefetchForTests());
  const Hello = ({ who }: { who: string }) => <p>hello {who}</p>;

  it('renders a prefetched chunk in the very same render (no empty first frame)', async () => {
    const load = async () => ({ Hello });
    await prefetch(load);
    const { container } = render(<Lazy load={load} pick={(m) => m.Hello} who="ann" />);
    expect(container.textContent).toBe('hello ann'); // synchronously, before any effect or promise
  });

  it('an un-prefetched chunk renders nothing first, then the component; the second mount is immediate', async () => {
    const load = async () => ({ Hello });
    const first = render(<Lazy load={load} pick={(m) => m.Hello} who="bob" />);
    expect(first.container.textContent).toBe('');
    await vi.waitFor(() => expect(first.container.textContent).toBe('hello bob'));
    first.unmount();
    const second = render(<Lazy load={load} pick={(m) => m.Hello} who="bob" />);
    expect(second.container.textContent).toBe('hello bob');
  });

  it('shows "!" when the chunk fails', async () => {
    const load = async (): Promise<{ Hello: typeof Hello }> => {
      throw new Error('x');
    };
    const { container } = render(<Lazy load={load} pick={(m) => m.Hello} who="x" />);
    await vi.waitFor(() => expect(container.textContent).toBe('!'));
  });
});
