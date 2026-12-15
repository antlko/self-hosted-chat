/**
 * Action registry (ADR-015): ONE list feeds the paperclip menu and the `/` command popup. Eager and tiny; every heavy part (editors, sheets) stays behind
 * the `run` / `preload` functions of the feature that registers them.
 *
 * Built-in rows exist from the start: photo, file, transfer (they `run` through the hidden file inputs of media/Attach) and todo, poll, article
 * (no `run` yet = not available = not shown anywhere). A feature plugs in without touching this file or the composer:
 *   registerAction({ id: 'todo', run: (ctx) => { ... composerTakeover.value = { chatId: ctx.chatId, render } }, preload: () => void import('./editor') })
 * `registerAction` MERGES into the row with that id (a new id adds a row; `order` / `cmd` / `icon` / `labelKey` are then required).
 * A row is available when it has a `run` and its own `available(chatId)` (default true) agrees.
 */
import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import { chats } from '../../app/state';
import { IconFileDoc, IconImage, IconTransfer } from '../media/icons';
import { IconArticle, IconChecklist, IconPoll } from './icons';
import { pickFiles } from './pickers';

export interface RunCtx {
  chatId: string;
  /** Text after the command (`/todo Groceries` -> "Groceries"); '' from the menu. */
  args: string;
  /** True when called from a user gesture (a key press or a tap): file inputs may be opened. */
  gesture: boolean;
}

export interface Action {
  id: string;
  /** Command without the slash (`/file`); absent = menu only (photo). */
  cmd?: string;
  aliases?: readonly string[];
  /** Position in the menu and in the popup. */
  order: number;
  /** Colour of the circle icon (a `--tile-*` token name without the prefix). */
  tone: 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'teal' | 'grey';
  icon: ComponentType;
  labelKey: string;
  /** One line in the popup; falls back to nothing. */
  descKey?: string;
  /** Tooltip of the menu row. */
  hintKey?: string;
  /** Extra condition beyond "has run" (chat kind, WebRTC, ...). */
  available?: (chatId: string) => boolean;
  /** Warm the lazy chunk (called when the row is highlighted in the popup / the menu opens). */
  preload?: () => void;
  run?: (ctx: RunCtx) => void;
}

/** An action that has a slash command. */
export type Command = Action & { cmd: string };

export type ActionPatch = Partial<Action> & { id: string };

/** The 1:1 peer for direct transfer: only in an active, unblocked direct chat. */
export const xferPeer = (chatId: string) => {
  const chat = chats.value.find((c) => c.chatId === chatId);
  return chat?.kind === 'direct' && chat.state === 'active' && chat.blockedBy.length === 0 ? chat.members.find((m) => !m.self && !m.left) : undefined;
};
/** Direct transfer needs a peer and WebRTC in a secure context. */
export const canXfer = (chatId: string): boolean => !!xferPeer(chatId) && typeof RTCPeerConnection !== 'undefined' && globalThis.isSecureContext !== false;

const builtin = (): Action[] => [
  {
    id: 'photo',
    order: 10,
    tone: 'blue',
    icon: IconImage,
    labelKey: 'media.photo',
    run: () => pickFiles('photo'),
  },
  {
    id: 'file',
    cmd: 'file',
    order: 20,
    tone: 'orange',
    icon: IconFileDoc,
    labelKey: 'media.file',
    descKey: 'cmd.file.desc',
    run: () => pickFiles('file'),
  },
  {
    id: 'todo',
    cmd: 'todo',
    aliases: ['checklist'],
    order: 30,
    tone: 'green',
    icon: IconChecklist,
    labelKey: 'act.todo',
    descKey: 'cmd.todo.desc',
  },
  {
    id: 'poll',
    cmd: 'vote',
    aliases: ['poll'],
    order: 40,
    tone: 'purple',
    icon: IconPoll,
    labelKey: 'act.poll',
    descKey: 'cmd.poll.desc',
  },
  {
    id: 'article',
    cmd: 'article',
    order: 50,
    tone: 'teal',
    icon: IconArticle,
    labelKey: 'act.article',
    descKey: 'cmd.article.desc',
  },
  {
    id: 'transfer',
    cmd: 'transfer',
    order: 60,
    tone: 'grey',
    icon: IconTransfer,
    labelKey: 'xfer.menu',
    descKey: 'cmd.transfer.desc',
    hintKey: 'xfer.menuHint',
    available: canXfer,
    run: () => pickFiles('xfer'),
  },
];

const rows = signal<Action[]>(builtin());
const sorted = (l: Action[]): Action[] => [...l].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));

/** Add or complete a row. Returns a function that puts the previous state of that row back. */
export function registerAction(patch: ActionPatch): () => void {
  const prev = rows.peek().find((a) => a.id === patch.id);
  const next = { ...prev, ...patch } as Action;
  rows.value = sorted([...rows.peek().filter((a) => a.id !== patch.id), next]);
  return () => {
    if (rows.peek().find((a) => a.id === patch.id) !== next) return;
    rows.value = sorted([...rows.peek().filter((a) => a.id !== patch.id), ...(prev ? [prev] : [])]);
  };
}

export const isAvailable = (a: Action, chatId: string): boolean => typeof a.run === 'function' && (a.available ? a.available(chatId) : true);

/** Rows to show for this chat, in order (reactive: read inside a component). */
export const availableActions = (chatId: string): Action[] => rows.value.filter((a) => isAvailable(a, chatId));

/** Commands (rows with `cmd`) available in this chat. */
export const availableCommands = (chatId: string): Command[] => availableActions(chatId).filter((a): a is Command => !!a.cmd);

/** Test hook: back to the built-in rows. */
export function resetActionsForTests(): void {
  rows.value = builtin();
}
