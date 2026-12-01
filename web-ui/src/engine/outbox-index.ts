/**
 * The in-memory outbox with a per-chat index. It is a drop-in `Map<clientMsgId, OutboxRecord>`: every `set` / `delete` / `clear` keeps
 * the index current, so callers never maintain it. Records are replaced, never mutated in place (that is how the engine already works).
 *
 * What the index answers without scanning the whole outbox:
 *  - `hasUnsealed(chatId)`: O(1);
 *  - `chatItems(chatId)`: the chat's rows sorted by ordinal, cached until THAT chat changes;
 *  - `sendableByChat()`: per chat the pending + sealed rows sorted by ordinal (what the flush loop may send), cached per chat.
 * `mergeByOrdinal` then walks those lists in exact global ordinal order (k-way merge) and stops as early as the caller wants.
 */
import type { OutboxRecord } from '../store/types';

interface Bucket {
  ids: Set<string>;
  unsealed: number;
  sorted: OutboxRecord[] | null;
  sendable: OutboxRecord[] | null;
}

export class OutboxMap extends Map<string, OutboxRecord> {
  private readonly buckets = new Map<string, Bucket>();

  override set(key: string, value: OutboxRecord): this {
    const old = super.get(key);
    if (old) this.unindex(key, old);
    super.set(key, value);
    let b = this.buckets.get(value.chatId);
    if (!b) this.buckets.set(value.chatId, (b = { ids: new Set(), unsealed: 0, sorted: null, sendable: null }));
    b.ids.add(key);
    if (value.unsealed) b.unsealed++;
    b.sorted = b.sendable = null;
    return this;
  }

  override delete(key: string): boolean {
    const old = super.get(key);
    if (!old) return false;
    this.unindex(key, old);
    return super.delete(key);
  }

  override clear(): void {
    super.clear();
    this.buckets.clear();
  }

  private unindex(key: string, old: OutboxRecord): void {
    const b = this.buckets.get(old.chatId);
    if (!b) return;
    b.ids.delete(key);
    if (old.unsealed) b.unsealed--;
    b.sorted = b.sendable = null;
    if (!b.ids.size) this.buckets.delete(old.chatId);
  }

  hasUnsealed(chatId: string): boolean {
    return (this.buckets.get(chatId)?.unsealed ?? 0) > 0;
  }

  /** Rows of one chat by ordinal ascending. The array is a snapshot that is replaced (never edited) on change: do not mutate it. */
  chatItems(chatId: string): readonly OutboxRecord[] {
    const b = this.buckets.get(chatId);
    if (!b) return [];
    return (b.sorted ??= [...b.ids].map((id) => super.get(id)!).sort((x, y) => x.ordinal - y.ordinal));
  }

  /** Per chat: pending, sealed rows by ordinal ascending (chats without any are left out). Snapshots, see chatItems. */
  sendableByChat(): readonly (readonly OutboxRecord[])[] {
    const out: (readonly OutboxRecord[])[] = [];
    for (const [chatId, b] of this.buckets) {
      b.sendable ??= this.chatItems(chatId).filter((o) => o.state === 'pending' && !o.unsealed);
      if (b.sendable.length) out.push(b.sendable);
    }
    return out;
  }
}

/**
 * Walks several ordinal-sorted lists in global ordinal order. `visit` returns false to drop the rest of that list (a chat that is
 * backed off or closed) and the walk ends when `visit` returns 'stop' or every list is exhausted.
 */
export async function mergeByOrdinal(lists: readonly (readonly OutboxRecord[])[], visit: (o: OutboxRecord) => Promise<boolean | 'stop'> | boolean | 'stop'): Promise<void> {
  // binary min-heap of cursors keyed by the ordinal of the next row
  const heap: { l: readonly OutboxRecord[]; i: number }[] = lists.map((l) => ({ l, i: 0 }));
  const key = (n: { l: readonly OutboxRecord[]; i: number }): number => n.l[n.i]!.ordinal;
  const down = (k: number): void => {
    for (;;) {
      let m = k;
      for (const c of [2 * k + 1, 2 * k + 2]) if (c < heap.length && key(heap[c]!) < key(heap[m]!)) m = c;
      if (m === k) return;
      [heap[k], heap[m]] = [heap[m]!, heap[k]!];
      k = m;
    }
  };
  for (let k = (heap.length >> 1) - 1; k >= 0; k--) down(k);
  while (heap.length) {
    const top = heap[0]!;
    const r = await visit(top.l[top.i]!);
    if (r === 'stop') return;
    top.i++;
    if (r === false || top.i >= top.l.length) {
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        down(0);
      }
    } else down(0);
  }
}
