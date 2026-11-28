/** Reconnect backoff: 0.5 s doubling to 30 s, +-30% jitter. */
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 30_000;
export const BACKOFF_JITTER = 0.3;

export class Backoff {
  private attempt = 0;
  constructor(
    private readonly random: () => number = Math.random,
    private readonly base = BACKOFF_BASE_MS,
    private readonly max = BACKOFF_MAX_MS,
    private readonly jitter = BACKOFF_JITTER,
  ) {}

  /** Delay before the next attempt; advances the schedule. */
  next(): number {
    const nominal = Math.min(this.max, this.base * 2 ** Math.min(this.attempt, 20));
    this.attempt++;
    const j = 1 + (this.random() * 2 - 1) * this.jitter;
    return Math.round(nominal * j);
  }

  /** Call after a successful connection (welcome received). */
  reset(): void {
    this.attempt = 0;
  }

  get attempts(): number {
    return this.attempt;
  }
}
