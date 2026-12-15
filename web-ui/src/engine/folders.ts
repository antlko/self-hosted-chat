/**
 * Chat pins and folders ("tabs" over the chat list). Local to this device like the archive: stored in the `settings` table
 * (sealed at rest), never synced. See docs/CLIENT-ENGINE.md "Pinned chats and folders".
 *
 *   chatFolders: { pins: string[]; folders: { id, name, chatIds, pins }[] }
 *     pins            pinned chats of the built-in "All" tab (newest pin first)
 *     folders[].chatIds  the chats the user put into the folder (explicit choice)
 *     folders[].direct / groups  automatic categories: every 1:1 chat / every group (union with chatIds; absent = false, so older records keep their behaviour)
 *     folders[].pins     pinned chats of that folder (each one belongs to the folder: chosen or matched by a category)
 *     allIndex        position of the built-in "All" tab among the tabs (0 = first, folders.length = last; absent = 0)
 *   `pins` lists are in DISPLAY order (first = top); pin() puts the new pin first, reorderPins() rewrites the order.
 */
import { EngineError } from './errors';
import { put } from '../store/types';
import type { Ctx } from './ctx';
import { Mutex, newUuid } from './util';

export const MAX_PINS = 5;
export const MAX_FOLDERS = 20;
export const MAX_FOLDER_NAME = 30;

export interface ChatFolder {
  id: string;
  name: string;
  chatIds: string[];
  pins: string[];
  /** Automatically includes every direct (1:1) chat. */
  direct: boolean;
  /** Automatically includes every group. */
  groups: boolean;
}
export interface ChatFoldersState {
  /** Pinned chats of the "All" tab. */
  pins: string[];
  folders: ChatFolder[];
  /** Where the built-in "All" tab sits among the tabs: 0 = first, `folders.length` = last. */
  allIndex: number;
}

/** Folder membership rule: a chat is in a folder when it was chosen explicitly OR its category is switched on (union; there is no exclude). */
export function folderIncludes(f: Pick<ChatFolder, 'chatIds' | 'direct' | 'groups'>, chat: { chatId: string; kind: string }): boolean {
  return f.chatIds.includes(chat.chatId) || (f.direct && chat.kind === 'direct') || (f.groups && chat.kind === 'group');
}

/** Tab ids in display order: 'all' at `allIndex`, folders in their own order. */
export function tabOrder(s: Pick<ChatFoldersState, 'folders' | 'allIndex'>): string[] {
  const ids = s.folders.map((f) => f.id);
  ids.splice(Math.max(0, Math.min(s.allIndex, ids.length)), 0, 'all');
  return ids;
}

const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100;
const ids = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter(str))] : []);

export function cleanName(raw: string): string {
  const n = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > MAX_FOLDER_NAME) throw new EngineError('BAD_ARGUMENT', 'folder name must be 1-30 characters');
  return n;
}

export class ChatFolders {
  private st: ChatFoldersState = { pins: [], folders: [], allIndex: 0 };
  private readonly mu = new Mutex();
  constructor(private readonly c: Ctx) {}

  get(): ChatFoldersState {
    return this.st; // replaced, never mutated: callers may keep it
  }

  async load(): Promise<void> {
    const raw = await this.c.store.getSetting<Partial<ChatFoldersState>>('chatFolders');
    const seen = new Set<string>();
    const folders: ChatFolder[] = [];
    for (const f of Array.isArray(raw?.folders) ? raw!.folders : []) {
      if (!f || !str(f.id) || seen.has(f.id) || typeof f.name !== 'string' || !f.name.trim()) continue;
      seen.add(f.id);
      const chatIds = ids(f.chatIds).filter((id) => this.c.chats.has(id));
      const g: ChatFolder = { id: f.id, name: f.name.trim().slice(0, MAX_FOLDER_NAME), chatIds, pins: [], direct: f.direct === true, groups: f.groups === true };
      g.pins = ids(f.pins).filter((id) => this.inFolder(g, id)).slice(0, MAX_PINS);
      folders.push(g);
    }
    const pins = ids(raw?.pins).filter((id) => this.c.chats.has(id)).slice(0, MAX_PINS);
    const ai = raw?.allIndex;
    const allIndex = typeof ai === 'number' && Number.isInteger(ai) ? Math.max(0, Math.min(ai, folders.length)) : 0;
    this.st = { pins, folders, allIndex };
    const before = (raw?.folders?.length ?? 0) + (raw?.pins?.length ?? 0);
    if (raw && before !== folders.length + pins.length) await this.c.apply([this.op()]);
  }

  /** Does the chat belong to the folder (explicit choice or category)? */
  private inFolder(f: ChatFolder, chatId: string): boolean {
    const c = this.c.chats.get(chatId);
    return !!c && folderIncludes(f, { chatId, kind: c.kind });
  }

  private op() {
    return put('settings', { key: 'chatFolders', value: this.st });
  }

  /** Runs `fn` on a copy; persists and publishes the result (rolled back when the store refuses). */
  private change(fn: (s: ChatFoldersState) => ChatFoldersState | void): Promise<void> {
    return this.mu.run(async () => {
      const draft: ChatFoldersState = { pins: [...this.st.pins], allIndex: this.st.allIndex, folders: this.st.folders.map((f) => ({ ...f, chatIds: [...f.chatIds], pins: [...f.pins] })) };
      const next = fn(draft) ?? draft;
      if (JSON.stringify(next) === JSON.stringify(this.st)) return;
      const prev = this.st;
      this.st = next;
      try {
        await this.c.apply([this.op()]);
      } catch (e) {
        this.st = prev;
        throw e;
      }
      this.c.events.emit('chatFolders', {});
      this.c.emitChats(...new Set([...prev.pins, ...next.pins, ...prev.folders.flatMap((f) => f.pins), ...next.folders.flatMap((f) => f.pins)]));
    });
  }

  private folder(s: ChatFoldersState, id: string): ChatFolder {
    const f = s.folders.find((x) => x.id === id);
    if (!f) throw new EngineError('NOT_FOUND', 'unknown folder');
    return f;
  }

  /** `folderId` null/undefined = the "All" tab. */
  async pin(chatId: string, folderId?: string | null): Promise<void> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND', 'unknown chat');
    await this.change((s) => {
      const list = folderId ? this.folder(s, folderId) : s;
      if (folderId && !this.inFolder(list as ChatFolder, chatId)) throw new EngineError('BAD_ARGUMENT', 'chat is not in this folder');
      if (list.pins.includes(chatId)) return;
      if (list.pins.length >= MAX_PINS) throw new EngineError('BAD_ARGUMENT', 'too many pinned chats', { max: MAX_PINS });
      list.pins.unshift(chatId);
    });
  }

  unpin(chatId: string, folderId?: string | null): Promise<void> {
    return this.change((s) => {
      const list = folderId ? this.folder(s, folderId) : s;
      list.pins = list.pins.filter((x) => x !== chatId);
    });
  }

  async createFolder(name: string, chatIds: string[] = []): Promise<string> {
    const n = cleanName(name);
    const id = newUuid();
    await this.change((s) => {
      if (s.folders.length >= MAX_FOLDERS) throw new EngineError('BAD_ARGUMENT', 'too many folders', { max: MAX_FOLDERS });
      s.folders.push({ id, name: n, chatIds: ids(chatIds).filter((x) => this.c.chats.has(x)), pins: [], direct: false, groups: false });
    });
    return id;
  }

  renameFolder(id: string, name: string): Promise<void> {
    const n = cleanName(name);
    return this.change((s) => {
      this.folder(s, id).name = n;
    });
  }

  deleteFolder(id: string): Promise<void> {
    return this.change((s) => {
      this.folder(s, id);
      const at = tabOrder(s).indexOf(id);
      s.folders = s.folders.filter((f) => f.id !== id);
      if (at >= 0 && at < s.allIndex) s.allIndex--;
    });
  }

  /** The explicit chat choice of a folder; chats that leave it lose their pin there. */
  setFolderChats(id: string, chatIds: string[]): Promise<void> {
    return this.change((s) => {
      const f = this.folder(s, id);
      f.chatIds = ids(chatIds).filter((x) => this.c.chats.has(x));
      f.pins = f.pins.filter((x) => this.inFolder(f, x));
    });
  }

  /** The automatic categories of a folder; pins that no longer belong to it are dropped. */
  setFolderFilters(id: string, filters: { direct: boolean; groups: boolean }): Promise<void> {
    return this.change((s) => {
      const f = this.folder(s, id);
      f.direct = filters.direct === true;
      f.groups = filters.groups === true;
      f.pins = f.pins.filter((x) => this.inFolder(f, x));
    });
  }

  /** New display order of the pinned chats of a tab (`folderId` null = "All"). Only the current pins count: unknown ids are ignored, pins missing from `order` keep their relative order after. */
  reorderPins(order: string[], folderId?: string | null): Promise<void> {
    return this.change((s) => {
      const list = folderId ? this.folder(s, folderId) : s;
      const rank = new Map(order.map((x, i) => [x, i] as const));
      list.pins = [...list.pins].sort((a, b) => (rank.get(a) ?? 1e6) - (rank.get(b) ?? 1e6));
    });
  }

  /** Order of ALL tabs including the built-in one (id 'all'). Unknown ids are ignored, missing folders keep their order at the end. */
  reorderTabs(order: string[]): Promise<void> {
    return this.change((s) => {
      const rank = new Map(order.map((x, i) => [x, i] as const));
      s.folders = [...s.folders].sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6));
      const at = rank.get('all');
      if (at === undefined) return;
      s.allIndex = [...order.filter((x) => x === 'all' || s.folders.some((f) => f.id === x))].indexOf('all');
    });
  }

  /** `order`: folder ids in the wanted order; unknown ids are ignored, missing ones keep their relative order at the end. */
  reorderFolders(order: string[]): Promise<void> {
    return this.change((s) => {
      const rank = new Map(order.map((x, i) => [x, i] as const));
      s.folders = [...s.folders].sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6));
    });
  }

  /** A chat was erased from this device. */
  forgetChat(chatId: string): Promise<void> {
    return this.change((s) => {
      s.pins = s.pins.filter((x) => x !== chatId);
      for (const f of s.folders) {
        f.chatIds = f.chatIds.filter((x) => x !== chatId);
        f.pins = f.pins.filter((x) => x !== chatId);
      }
    });
  }
}
