import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import type { ChatSummary, MessageView } from '../engine';
import { createKeyedRegistry, createRegistry } from './slots';

/** Chat header icons (call buttons, in-chat search). 0-3 icons fit at 320 px. Components render null when they do not apply. */
export const headerActions = createRegistry<{ chat: ChatSummary }>();

/** Left of the message field (attach). */
export const composerLeft = createRegistry<{ chatId: string; hasText: boolean }>();

/** Right of the message field while the input is EMPTY (mic). The send button replaces it as soon as there is text. */
export const composerRight = createRegistry<{ chatId: string }>();

/** Bubble content per body kind: 'text', 'call' are built in; media stages register 'photo' | 'file' | 'voice'. Unknown kinds render a calm placeholder. */
export const bubbleKinds = createKeyedRegistry<{ msg: MessageView }>();

/** Extra controls under the chat-list header (global search field). */
export const listHeaderExtras = createRegistry<object>();

/** While set, the chat list column shows this instead of the chat rows (search results). Pass null to restore the list. */
export const listOverride = signal<ComponentChildren | null>(null);
export const setListOverride = (node: ComponentChildren | null): void => {
  listOverride.value = node;
};

/** Full-width strips at the very top of the app (the green "call in progress" bar). Every component renders null when it does not apply; the host measures the strips and pushes the app content down (--banner-h). */
export const appBanners = createRegistry<object>();
