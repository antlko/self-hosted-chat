import { signal } from '@preact/signals';

/**
 * Which targets are effectively pinned, per chat (ADR-013). Tiny on purpose: the Bubble (initial chunk) reads it for the pin icon next to the
 * time; the lazy PinBar (one subscription per open chat) writes it. Never persisted.
 */
export const pinned = signal<Readonly<Record<string, ReadonlySet<string>>>>({});

export function setPinned(chatId: string, ids: ReadonlySet<string> | null): void {
  const cur = pinned.peek();
  if (!ids || ids.size === 0) {
    if (!(chatId in cur)) return;
    const rest = { ...cur };
    delete rest[chatId];
    pinned.value = rest;
  } else pinned.value = { ...cur, [chatId]: ids };
}
