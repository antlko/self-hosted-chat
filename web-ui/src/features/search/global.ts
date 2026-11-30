import { onLock } from '../../app/lockCleanup';
import { setListOverride } from '../../ui/extensions';
import { getService, jump, output, phase, query } from './state';
import { createElement } from 'preact';
import { Lazy } from '../../ui/Lazy';

let runId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let limit = 100;
const RESULTS = createElement(Lazy as never, { load: () => import('./Results'), pick: (m: typeof import('./Results')) => m.Results } as never);

export const PAGE_LIMIT = 1000;

/** Runs the global search for the field's current text (stale answers are dropped). */
export async function runSearch(text: string, more = false): Promise<void> {
  const trimmed = text.trim();
  const id = ++runId;
  if (!trimmed) {
    limit = 100;
    output.value = null;
    phase.value = 'idle';
    setListOverride(null);
    return;
  }
  if (!more) limit = 100;
  setListOverride(RESULTS);
  phase.value = 'busy';
  try {
    const svc = await getService();
    await svc.start();
    const r = await svc.search(trimmed, { limit });
    if (id !== runId) return;
    output.value = { text: trimmed, query: r.query, rows: r.rows, total: r.total, fuzzy: r.fuzzy };
    phase.value = 'done';
  } catch {
    if (id === runId) phase.value = 'error';
  }
}

/** Debounced, called on every keystroke. */
export function scheduleSearch(text: string): void {
  clearTimeout(timer);
  timer = setTimeout(() => void runSearch(text), text.trim() ? 90 : 0);
}

export function loadMore(): void {
  if (limit >= PAGE_LIMIT) return;
  limit = Math.min(PAGE_LIMIT, limit * 2);
  void runSearch(query.peek(), true);
}

export function clearSearch(): void {
  clearTimeout(timer);
  query.value = '';
  void runSearch('');
}

// App lock: the query, the result rows and a pending jump are message content; a search still running is dropped (runId moves on).
onLock(() => {
  clearSearch();
  jump.value = null;
});
