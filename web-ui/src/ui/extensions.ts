import { signal } from '@preact/signals';
import type { ComponentChildren, ComponentType } from 'preact';
import type { ChatSummary, MessageView } from '../engine';
import { createKeyedRegistry, createRegistry } from './slots';

/** Chat header icons (call buttons, in-chat search). 0-3 icons fit at 320 px. Components render null when they do not apply. */
export const headerActions = createRegistry<{ chat: ChatSummary }>();

/** Left of the message field (attach). */
export const composerLeft = createRegistry<{
  chatId: string;
  hasText: boolean;
}>();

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

/** What a composer plugin gets: the chat, the field, and two helpers that keep the send button, autogrow and the draft in step. */
export interface ComposerCtx {
  chatId: string;
  el: HTMLTextAreaElement;
  /** Empty the field (and its draft). */
  clear(): void;
  /** Replace the text, caret at the end. */
  setText(s: string): void;
}

/**
 * Behaviour hooked into the message field (ADR-015). `onInput` runs after every edit. `onKeyDown` runs BEFORE the built-in Enter-to-send and is skipped
 * while an IME composition is going on; return true to say "handled" (the composer then calls preventDefault and does nothing else with the key).
 * `Above` renders above the pill (popups). Register with a unique id; `order` decides who sees keys first (lower first).
 */
export interface ComposerPlugin {
  onInput?(ctx: ComposerCtx): void;
  onKeyDown?(e: KeyboardEvent, ctx: ComposerCtx): boolean;
  Above?: ComponentType<{ ctx: ComposerCtx }>;
}
export interface ComposerPluginEntry extends ComposerPlugin {
  id: string;
  order: number;
}
const plugins = signal<ComposerPluginEntry[]>([]);
export const composerPlugins = {
  /** Reactive list, sorted by order then id. */
  list: (): ComposerPluginEntry[] => plugins.value,
  register(id: string, order: number, plugin: ComposerPlugin): () => void {
    const entry = { ...plugin, id, order };
    plugins.value = [...plugins.value.filter((e) => e.id !== id), entry].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
    return () => {
      plugins.value = plugins.value.filter((e) => e !== entry);
    };
  },
  clear: (): void => {
    plugins.value = [];
  },
};

/**
 * While set (and `chatId` is the open chat) the composer pill is replaced IN PLACE by `render(close)`: the sheet grows upward, is at most 60 vh
 * (of the visual viewport, so the on-screen keyboard is respected), and scrolls inside. The field underneath keeps its text. `close()` removes it
 * (only if it is still this takeover) and gives the focus back to the field on desktop.
 */
export interface ComposerTakeover {
  chatId: string;
  render(close: () => void): ComponentChildren;
}
export const composerTakeover = signal<ComposerTakeover | null>(null);
