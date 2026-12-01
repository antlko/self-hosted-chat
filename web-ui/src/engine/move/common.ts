/** Shared by both sides of the QR move (docs/PROTOCOL.md section 16). */
import { ApiError } from '../errors';
import type { MoveFailure } from './types';

/** Poll interval: the server allows 1 request per second per move (burst 3); two seconds leaves room for a second tab. */
export const POLL_MS = 2000;
export const POLL_SLOW_MS = 5000;

/** Tiny observable: listeners get every state object. */
export class Watchers<S> {
  private readonly fns = new Set<(s: S) => void>();
  on(fn: (s: S) => void): () => void {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  emit(s: S): void {
    for (const f of [...this.fns]) {
      try {
        f(s);
      } catch {
        /* a broken listener never stops the move */
      }
    }
  }
}

/** What a failed rendezvous call means to the person holding the phone. `null` = not an ApiError. */
export function reasonOf(e: unknown): MoveFailure | null {
  if (!(e instanceof ApiError)) return null;
  if (e.isNetwork) return 'offline';
  if (e.status === 409 && e.code === 'move_active') return 'active';
  if (e.status === 409 && e.code === 'bad_state') return 'busy';
  if (e.status === 409) return 'refused';
  if (e.status === 404) return 'expired';
  if (e.status === 413) return 'too-large';
  if (e.status === 429) return 'throttled';
  if (e.status === 503) return 'busy';
  if (e.status === 400) return 'refused';
  return 'failed';
}

/** Poll interval of a move (tests shorten it through `EngineOptions.testHooks.movePollMs`). */
export const pollMs = (o: { testHooks?: { movePollMs?: number } }): number => o.testHooks?.movePollMs ?? POLL_MS;
