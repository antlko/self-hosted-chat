// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import { Engine } from './engine';
import { EngineError } from './errors';
import { FakeBackend } from './fake-backend.test-util';
import { MAX_PINS, folderIncludes, tabOrder } from './folders';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function setup(n = 7) {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const mk = (): Promise<Engine> => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  let e = await mk();
  await e.onboard({ setupToken: 't' });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await e.createChat('group', `G${i}`));
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  return {
    ids,
    store,
    get e() {
      return e;
    },
    restart: async () => {
      await e.stop();
      e = await mk();
      await e.start();
      await until('online again', () => e.connectionState === 'connected');
    },
  };
}
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof EngineError ? e.code : 'other'));

describe('pinned chats and folders (engine)', () => {
  it('pins to the All tab, newest pin first, max 5, unpin; emits chatFolders and chats', async () => {
    const s = await setup();
    const seen: string[] = [];
    s.e.events.on('chatFolders', () => seen.push('f'));
    const chatEv: string[][] = [];
    s.e.events.on('chats', (p) => chatEv.push(p.chatIds));
    for (const id of s.ids.slice(0, MAX_PINS)) await s.e.pinChat(id);
    expect(s.e.getChatFolders().pins).toEqual([...s.ids.slice(0, MAX_PINS)].reverse());
    expect(seen).toHaveLength(MAX_PINS);
    expect(chatEv.flat()).toContain(s.ids[0]);
    expect(await code(s.e.pinChat(s.ids[5]!))).toBe('BAD_ARGUMENT');
    await s.e.pinChat(s.ids[0]!); // already pinned: no-op
    expect(s.e.getChatFolders().pins).toHaveLength(MAX_PINS);
    await s.e.unpinChat(s.ids[0]!);
    expect(s.e.getChatFolders().pins).not.toContain(s.ids[0]);
    await s.e.pinChat(s.ids[5]!);
    expect(await code(s.e.pinChat('nope'))).toBe('NOT_FOUND');
    await s.e.stop();
  });

  it('pins are per folder: a folder keeps its own pins, only for chats it holds', async () => {
    const s = await setup();
    const [a, b, c] = s.ids as [string, string, string];
    const f = await s.e.createChatFolder('  Work   team ', [a, b]);
    expect(s.e.getChatFolders().folders[0]).toMatchObject({ id: f, name: 'Work team', chatIds: [a, b], pins: [] });
    await s.e.pinChat(b, f);
    await s.e.pinChat(a); // All tab
    expect(s.e.getChatFolders().pins).toEqual([a]);
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([b]);
    expect(await code(s.e.pinChat(c, f))).toBe('BAD_ARGUMENT'); // not in the folder
    expect(await code(s.e.pinChat(a, 'no-such-folder'))).toBe('NOT_FOUND');
    for (const id of s.ids.slice(2)) await s.e.setChatFolderChats(f, [a, b, id]); // moving chats around keeps the pin of b only while b stays
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([b]);
    await s.e.setChatFolderChats(f, [a]);
    expect(s.e.getChatFolders().folders[0]).toMatchObject({ chatIds: [a], pins: [] });
    await s.e.stop();
  });

  it('folder CRUD: validation, rename, reorder, delete; the All pins survive a deleted folder', async () => {
    const s = await setup(2);
    expect(await code(s.e.createChatFolder('   '))).toBe('BAD_ARGUMENT');
    expect(await code(s.e.createChatFolder('x'.repeat(31)))).toBe('BAD_ARGUMENT');
    const f1 = await s.e.createChatFolder('One');
    const f2 = await s.e.createChatFolder('Two');
    const f3 = await s.e.createChatFolder('Three');
    await s.e.renameChatFolder(f2, 'Zwei');
    await s.e.reorderChatFolders([f3, f1]); // f2 is not named: it keeps its place after the named ones
    expect(s.e.getChatFolders().folders.map((f) => f.name)).toEqual(['Three', 'One', 'Zwei']);
    expect(await code(s.e.renameChatFolder('nope', 'x'))).toBe('NOT_FOUND');
    await s.e.pinChat(s.ids[0]!);
    await s.e.deleteChatFolder(f1);
    expect(s.e.getChatFolders().folders.map((f) => f.id)).toEqual([f3, f2]);
    expect(s.e.getChatFolders().pins).toEqual([s.ids[0]]);
    await s.e.stop();
  });

  it('limits the number of folders', async () => {
    const s = await setup(1);
    for (let i = 0; i < 20; i++) await s.e.createChatFolder(`F${i}`);
    expect(await code(s.e.createChatFolder('one more'))).toBe('BAD_ARGUMENT');
    await s.e.stop();
  });

  it('is stored in settings.chatFolders and survives a restart; never leaves the device', async () => {
    const s = await setup(3);
    const f = await s.e.createChatFolder('Keep', [s.ids[0]!, s.ids[1]!]);
    await s.e.pinChat(s.ids[1]!, f);
    await s.e.pinChat(s.ids[2]!);
    const raw = await s.store.getSetting<{ folders?: unknown }>('chatFolders');
    expect(JSON.stringify(raw)).not.toContain('Keep'); // sealed at rest
    const stored = await s.e.internals.ctx.store.getSetting<{ pins: string[]; folders: { name: string }[] }>('chatFolders');
    expect(stored!.folders[0]!.name).toBe('Keep');
    await s.restart();
    expect(s.e.getChatFolders()).toEqual({ pins: [s.ids[2]], folders: [{ id: f, name: 'Keep', chatIds: [s.ids[0], s.ids[1]], pins: [s.ids[1]], direct: false, groups: false }], allIndex: 0 });
    await s.e.stop();
  });

  it('a deleted chat is pruned from pins and folders (also if the event was missed: load() drops unknown ids)', async () => {
    const s = await setup(3);
    const [a, b] = s.ids as [string, string];
    const f = await s.e.createChatFolder('F', [a, b]);
    await s.e.pinChat(a);
    await s.e.pinChat(a, f);
    expect(await s.e.deleteChat(a)).toBe('deleted');
    await until('pruned', () => s.e.getChatFolders().pins.length === 0 && s.e.getChatFolders().folders[0]!.chatIds.length === 1);
    expect(s.e.getChatFolders().folders[0]).toMatchObject({ chatIds: [b], pins: [] });
    // simulate a crash between the erase and the prune: stale ids in the store
    await s.e.internals.ctx.apply([put('settings', { key: 'chatFolders', value: { pins: [a, b, 'ghost'], folders: [{ id: f, name: 'F', chatIds: [a, b, 'ghost'], pins: ['ghost', b] }] } })]);
    await s.restart();
    expect(s.e.getChatFolders()).toEqual({ pins: [b], folders: [{ id: f, name: 'F', chatIds: [b], pins: [b], direct: false, groups: false }], allIndex: 0 });
    await s.e.stop();
  });

  it('migration: a record written before categories / the movable "All" tab keeps its behaviour (explicit chats only, "All" first)', async () => {
    const s = await setup(3);
    const [a, b] = s.ids as [string, string];
    await s.e.internals.ctx.apply([put('settings', { key: 'chatFolders', value: { pins: [b], folders: [{ id: 'f-old', name: 'Old', chatIds: [a], pins: [a] }] } })]);
    await s.restart();
    expect(s.e.getChatFolders()).toEqual({ pins: [b], folders: [{ id: 'f-old', name: 'Old', chatIds: [a], pins: [a], direct: false, groups: false }], allIndex: 0 });
    expect(folderIncludes(s.e.getChatFolders().folders[0]!, { chatId: b, kind: 'group' })).toBe(false); // no category: only the explicit chat
    await s.e.stop();
  });

  it('categories: direct / groups are automatic, explicit chats are added on top (union), pins follow membership', async () => {
    const s = await setup(2); // two groups
    const d = await s.e.createChat('direct');
    const f = await s.e.createChatFolder('Mixed', [d]);
    const inF = (id: string) => folderIncludes(s.e.getChatFolders().folders[0]!, { chatId: id, kind: id === d ? 'direct' : 'group' });
    expect([inF(d), inF(s.ids[0]!), inF(s.ids[1]!)]).toEqual([true, false, false]);
    await s.e.setChatFolderFilters(f, { direct: false, groups: true });
    expect([inF(d), inF(s.ids[0]!), inF(s.ids[1]!)]).toEqual([true, true, true]); // d stays through the explicit choice
    await s.e.pinChat(s.ids[0]!, f); // a group: belongs through the category, not in chatIds
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([s.ids[0]]);
    await s.e.setChatFolderFilters(f, { direct: false, groups: false });
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([]); // no longer in the folder: the pin goes
    expect(await code(s.e.pinChat(s.ids[0]!, f))).toBe('BAD_ARGUMENT');
    await s.e.setChatFolderFilters(f, { direct: true, groups: false });
    expect(await code(s.e.pinChat(d, f))).toBe('ok');
    await s.restart();
    expect(s.e.getChatFolders().folders[0]).toMatchObject({ direct: true, groups: false, pins: [d] }); // persisted
    expect(await code(s.e.setChatFolderFilters('nope', { direct: true, groups: true }))).toBe('NOT_FOUND');
    await s.e.stop();
  });

  it('pinned chats can be reordered, per tab; the order persists; unknown ids are ignored, missing ones keep their place after', async () => {
    const s = await setup(4);
    const [a, b, c, d] = s.ids as [string, string, string, string];
    const f = await s.e.createChatFolder('F', [a, b, c]);
    for (const id of [a, b, c]) await s.e.pinChat(id); // pins: c b a (newest first)
    await s.e.pinChat(a, f);
    await s.e.pinChat(b, f);
    expect(s.e.getChatFolders().pins).toEqual([c, b, a]);
    await s.e.reorderPinnedChats([a, 'ghost', c, b]);
    expect(s.e.getChatFolders().pins).toEqual([a, c, b]);
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([b, a]); // the folder's own order is untouched
    await s.e.reorderPinnedChats([a, b], f);
    expect(s.e.getChatFolders().folders[0]!.pins).toEqual([a, b]);
    await s.e.reorderPinnedChats([b]); // c, a not mentioned: after b, in their old relative order
    expect(s.e.getChatFolders().pins).toEqual([b, a, c]);
    const seen: string[] = [];
    s.e.events.on('chatFolders', () => seen.push('f'));
    await s.e.reorderPinnedChats([b, a, c]); // no change: nothing stored, nothing emitted
    expect(seen).toEqual([]);
    await s.restart();
    expect(s.e.getChatFolders().pins).toEqual([b, a, c]);
    expect(await code(s.e.reorderPinnedChats([a], 'nope'))).toBe('NOT_FOUND');
    void d;
    await s.e.stop();
  });

  it('the "All" tab moves among the tabs; persists; deleting a folder before it keeps its place; default is first', async () => {
    const s = await setup(1);
    const f1 = await s.e.createChatFolder('One');
    const f2 = await s.e.createChatFolder('Two');
    expect(tabOrder(s.e.getChatFolders())).toEqual(['all', f1, f2]);
    await s.e.reorderChatTabs([f1, f2, 'all']);
    expect(tabOrder(s.e.getChatFolders())).toEqual([f1, f2, 'all']);
    await s.e.reorderChatTabs([f1, 'all', f2]);
    expect(s.e.getChatFolders().allIndex).toBe(1);
    await s.e.reorderChatTabs([f2, f1]); // "all" not mentioned: unchanged position index (clamped by tabOrder)
    expect(tabOrder(s.e.getChatFolders())).toEqual([f2, 'all', f1]);
    await s.restart();
    expect(tabOrder(s.e.getChatFolders())).toEqual([f2, 'all', f1]);
    await s.e.deleteChatFolder(f2); // "all" was behind it: it moves up with the others
    expect(tabOrder(s.e.getChatFolders())).toEqual(['all', f1]);
    await s.e.stop();
  });
});
