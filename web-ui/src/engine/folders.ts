/**
 * Chat pins and folders ("tabs" over the chat list). Local to this device like the archive: stored in the `settings` table
 * (sealed at rest), never synced. See docs/CLIENT-ENGINE.md "Pinned chats and folders".
 *
 *   chatFolders: { pins: string[]; folders: { id, name, chatIds, pins }[] }
 *     pins            pinned chats of the built-in "All" tab (newest pin first)
 *     folders[].chatIds  the chats the user put into the folder (explicit choice)
 *     folders[].pins     pinned chats of that folder (a subset of its chatIds)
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
}
export interface ChatFoldersState {
  /** Pinned chats of the "All" tab. */
  pins: string[];
  folders: ChatFolder[];
}

const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100;
const ids = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter(str))] : []);

export function cleanName(raw: string): string {
  const n = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > MAX_FOLDER_NAME) throw new EngineError('BAD_ARGUMENT', 'folder name must be 1-30 characters');
  return n;
}

export class ChatFolders {
  private st: ChatFoldersState = { pins: [], folders: [] };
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
      folders.push({ id: f.id, name: f.name.trim().slice(0, MAX_FOLDER_NAME), chatIds, pins: ids(f.pins).filter((id) => chatIds.includes(id)).slice(0, MAX_PINS) });
    }
    const pins = ids(raw?.pins).filter((id) => this.c.chats.has(id)).slice(0, MAX_PINS);
    this.st = { pins, folders };
    const before = (raw?.folders?.length ?? 0) + (raw?.pins?.length ?? 0);
    if (raw && before !== folders.length + pins.length) await this.c.apply([this.op()]);
  }

  private op() {
    return put('settings', { key: 'chatFolders', value: this.st });
  }

  /** Runs `fn` on a copy; persists and publishes the result (rolled back when the store refuses). */
  private change(fn: (s: ChatFoldersState) => ChatFoldersState | void): Promise<void> {
    return this.mu.run(async () => {
      const draft: ChatFoldersState = { pins: [...this.st.pins], folders: this.st.folders.map((f) => ({ ...f, chatIds: [...f.chatIds], pins: [...f.pins] })) };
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
      if (folderId && !(list as ChatFolder).chatIds.includes(chatId)) throw new EngineError('BAD_ARGUMENT', 'chat is not in this folder');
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
      s.folders.push({ id, name: n, chatIds: ids(chatIds).filter((x) => this.c.chats.has(x)), pins: [] });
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
      s.folders = s.folders.filter((f) => f.id !== id);
    });
  }

  /** The explicit chat choice of a folder; chats that leave it lose their pin there. */
  setFolderChats(id: string, chatIds: string[]): Promise<void> {
    return this.change((s) => {
      const f = this.folder(s, id);
      f.chatIds = ids(chatIds).filter((x) => this.c.chats.has(x));
      f.pins = f.pins.filter((x) => f.chatIds.includes(x));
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
