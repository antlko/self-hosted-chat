/**
 * Cooperative yielding for long loops on the main thread (history catch-up). Order of the caller's work is never changed;
 * the loop only hands the thread back to the browser (input, paint) between slices.
 */

interface SchedulerLike {
  yield?: () => Promise<void>;
}

/** One trip through the event loop: scheduler.yield (Chromium) -> MessageChannel (no timer clamping) -> setTimeout(0). */
export function yieldToEventLoop(): Promise<void> {
  const sch = (globalThis as { scheduler?: SchedulerLike }).scheduler;
  if (sch && typeof sch.yield === 'function') return sch.yield();
  if (typeof MessageChannel === 'function') {
    return new Promise<void>((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export const SLICE_BUDGET_MS = 10;

/** `await slice.maybeYield()` inside a loop: yields only when the current slice has used up its time budget. Returns true if it yielded. */
export class SliceYielder {
  private start: number;
  constructor(
    private readonly budgetMs: number = SLICE_BUDGET_MS,
    private readonly now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    private readonly yieldFn: () => Promise<void> = yieldToEventLoop,
  ) {
    this.start = now();
  }
  async maybeYield(): Promise<boolean> {
    if (this.now() - this.start < this.budgetMs) return false;
    await this.yieldFn();
    this.start = this.now();
    return true;
  }
}
