/**
 * Colour preferences of THIS device, in memory (initial bundle: a few lines). `chats`: chatId -> palette id (the chat's colour theme for me);
 * `list`: palette id of the chat-list panel. Filled from the sealed store (store.ts, lazy) once the app is ready; empty = the app's own colours.
 */
import { signal } from '@preact/signals';

export interface ColorPrefs {
  list: string;
  chats: Record<string, string>;
}
export const EMPTY_PREFS: ColorPrefs = { list: '', chats: {} };
export const colorPrefs = signal<ColorPrefs>(EMPTY_PREFS);
/** The palette id of a chat ('' = none). Read it in render: the component follows the signal. */
export const chatColorOf = (chatId: string): string => colorPrefs.value.chats[chatId] ?? '';
