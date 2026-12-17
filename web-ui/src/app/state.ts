import { signal } from '@preact/signals';
import { APP_BUILD, APP_VERSION } from '../pwa/version';
import { Engine, openIdbStore, type ChatFoldersState, type ChatSummary, type ConnectionState } from '../engine';
import { t } from '../i18n';
import { createDefaultDecryptBackend } from '../sync/worker-default';
import { loadEraseNote } from './eraseNote';
import { runLockCleanup } from './lockCleanup';
import { presenceVersion } from './presence';
import { navigate, parse, path } from './router';
import { toast, toasts } from './toast';

export type Boot = 'loading' | 'busy' | 'onboarding' | 'locked' | 'ready' | 'failed';

export const boot = signal<Boot>('loading');
/** Why the start failed (the error's name and message), shown on the failure screen so a report says what broke. */
export const bootError = signal('');
export const chats = signal<ChatSummary[]>([]);
const NO_FOLDERS: ChatFoldersState = { pins: [], folders: [], allIndex: 0 };
/** Pins and folders of this device (Engine.getChatFolders), refreshed on the `chatFolders` event. */
export const folderState = signal<ChatFoldersState>(NO_FOLDERS);
/** The tab shown over the chat list: 'all' or a folder id (this session only); '' = not chosen yet, the first tab is shown. */
export const chatTab = signal<string>('');
function refreshFolders(): void {
  folderState.value = engine.getChatFolders();
}
/** 'passive': another tab owns this account; this one is read-only (engine-level lock). */
export const tabState = signal<'active' | 'passive' | 'unsupported'>('active');
export const connection = signal<ConnectionState>('stopped');
/** Read-only connection diagnostic from the `connection` event: failed attempts in a row since the last `welcome`, and the step the latest one failed at. */
export interface ConnDiag {
  failures: number;
  lastFailure: 'api' | 'socket' | 'welcome' | null;
}
/** A big history is being pulled and decrypted (see `nextCatchingUp`): the chat list shows a quiet "Catching up" strip. */
export const catchingUp = signal(false);
/** More than this many messages outstanding turns the strip on; it stays on until at most CATCHUP_OFF are left (no flicker at the edge). */
export const CATCHUP_ON = 200;
export const CATCHUP_OFF = 20;
export function nextCatchingUp(was: boolean, outstanding: number): boolean {
  return was ? outstanding > CATCHUP_OFF : outstanding > CATCHUP_ON;
}
export const connectionDiag = signal<ConnDiag>({ failures: 0, lastFailure: null });
/** "Try again": connect now instead of waiting for the back-off (falls back to the normal reconnect path on an engine without `retryConnection`). */
export function retryConnection(): void {
  const e = engine as typeof engine & { retryConnection?: () => void };
  if (typeof e.retryConnection === 'function') e.retryConnection();
  else e.reconnect();
}
/** Chats erased on this device during this session: the shell leaves their screens at once (see Shell). */
export const goneChats = new Set<string>();
/** The server refuses this device for good (see Engine.accountGone): the app shows the recovery screen. */
export const accountGone = signal<'missing' | 'disabled' | 'moved' | null>(null);
export const appLock = signal<{ enabled: boolean }>({ enabled: false });
/** Set once, after the engine is created. */
export let engine!: Engine;
export function setEngineForTests(e: Engine): void {
  engine = e;
}

/** What the URL asked for on first load (hash is read once and removed from the address bar after use). */
export interface Entry {
  kind: 'setup' | 'invite' | 'restore' | 'none' | 'invalid';
  value: string;
}
export function readEntry(loc: Pick<Location, 'pathname' | 'hash'> = location): Entry {
  const raw = (loc.hash ?? '').replace(/^#/, '');
  const link = loc.pathname === '/setup' || loc.pathname === '/j' || loc.pathname === '/r';
  if (!link || !raw) return { kind: 'none', value: '' };
  let hash: string;
  try {
    hash = decodeURIComponent(raw).trim();
  } catch {
    return { kind: 'invalid', value: '' }; // malformed percent-encoding: calm "not an invite link" screen
  }
  if (!hash) return { kind: 'invalid', value: '' };
  return { kind: loc.pathname === '/setup' ? 'setup' : loc.pathname === '/r' ? 'restore' : 'invite', value: hash };
}
export const entry = signal<Entry>({ kind: 'none', value: '' });
/** The invite code this page load was opened with by a link (not pasted/scanned in New chat): joining it needs the user's tap. */
export const urlInvite = signal<string | null>(null);
/** The link this page load was opened with, kept even after `entry` is cleared: "Start over" re-opens it after the wipe. */
export let openedWith: Entry = { kind: 'none', value: '' };
/** A registered user dismissed the invite (Cancel / refused): the invite secret must not stay in memory for a later "Start over". */
export function setOpenedWithForTests(e: Entry): void {
  openedWith = e;
}
export function forgetOpenedWith(): void {
  openedWith = { kind: 'none', value: '' };
}
export function clearEntry(to?: string): void {
  entry.value = { kind: 'none', value: '' };
  urlInvite.value = null;
  if (to) openedWith = entry.value; // an invite that was joined (it navigates to the chat) is consumed: "Start over" must not reopen it
  const p = to ?? (location.pathname === '/setup' || location.pathname === '/j' || location.pathname === '/r' ? '/' : location.pathname);
  history.replaceState({ depth: 0 }, '', p);
  path.value = p;
}

// ---- change coalescing: engine events -> at most one render per frame --------------------------------------
type MsgListener = (change: 'added' | 'updated' | 'status') => void;
const msgListeners = new Map<string, Set<MsgListener>>();
const dirtyMsgs = new Map<string, Set<'added' | 'updated' | 'status'>>();
let chatsDirty = false;
let raf = 0;

export function onChatMessages(chatId: string, fn: MsgListener): () => void {
  let set = msgListeners.get(chatId);
  if (!set) msgListeners.set(chatId, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
  };
}

function schedule(): void {
  if (raf) return;
  raf = requestAnimationFrame(flush);
}

/** Keeps the previous object when nothing visible changed, so memoized rows skip rendering. */
function chatSig(c: ChatSummary): string {
  const lm = c.lastMessage;
  return [
    c.moved ? `${c.moved.userId}.${c.moved.kind}.${c.moved.verified}` : '', c.state, c.archived, c.title, c.name, c.unread, c.lastActivityTs, c.waitingForJoin, c.blockedBy.join(','), c.draft, c.syncStalled, c.role,
    lm ? `${lm.kind}|${lm.preview}|${lm.ts}|${lm.outgoing}|${lm.status ?? ''}` : '',
    c.avatarKey ?? '',
    c.members.map((m) => `${m.userId}:${m.name ?? ''}:${m.trust}:${m.left}:${m.keyChanged}:${m.newMemberPending}:${m.role}:${m.avatarKey ?? ''}`).join(';'),
  ].join('~');
}
const sigs = new Map<string, string>();
/** The engine object each row was last computed from: the engine hands out the SAME object while nothing about a chat changed, so its signature is not rebuilt. */
const seen = new Map<string, ChatSummary>();
const joinedAt = new Map<string, number>();
let waitingBefore = new Set<string>();
let initialFlushDone = false;

export function mergeChats(prev: ChatSummary[], next: ChatSummary[]): ChatSummary[] {
  const byId = new Map(prev.map((c) => [c.chatId, c] as const));
  const out = next.map((c) => {
    const old = byId.get(c.chatId);
    if (old && seen.get(c.chatId) === c) return old;
    seen.set(c.chatId, c);
    const s = chatSig(c);
    if (old && sigs.get(c.chatId) === s) return old;
    sigs.set(c.chatId, s);
    return c;
  });
  return out.length === prev.length && out.every((c, i) => c === prev[i]) ? prev : out; // same rows in the same order: the list signal does not fire
}

function flush(): void {
  raf = 0;
  if (chatsDirty) {
    chatsDirty = false;
    const next = mergeChats(chats.value, engine.listChats());
    // "someone joined" toast: waiting -> not waiting while I stay in the chat
    const nowWaiting = new Set(next.filter((c) => c.waitingForJoin).map((c) => c.chatId));
    if (initialFlushDone) {
      for (const c of next) {
        if (waitingBefore.has(c.chatId) && !c.waitingForJoin && c.state === 'active') joinedAt.set(c.chatId, Date.now());
      }
      // wait (up to 3 s) for the newcomer's name, which arrives in an encrypted profile message
      for (const [id, at] of joinedAt) {
        const c = next.find((x) => x.chatId === id);
        const name = c?.members.find((m) => !m.self && !m.left)?.name;
        if (name || Date.now() - at > 3000) {
          joinedAt.delete(id);
          toast(name ? t('invite.joined', { name }) : t('invite.joinedAnon'));
        }
      }
      if (joinedAt.size) setTimeout(() => { chatsDirty = true; schedule(); }, 500);
    }
    waitingBefore = nowWaiting;
    initialFlushDone = true;
    chats.value = next;
  }
  if (dirtyMsgs.size) {
    const d = [...dirtyMsgs];
    dirtyMsgs.clear();
    for (const [chatId, changes] of d) {
      const ls = msgListeners.get(chatId);
      if (!ls) continue;
      const change = changes.has('added') ? 'added' : changes.has('updated') ? 'updated' : 'status';
      for (const l of ls) l(change);
    }
  }
}

/** The app lock was engaged: the Unlock screen shows, so nothing decrypted may stay in the UI layer (titles, names, previews, drafts, media). */
export function lockCleanup(): void {
  sigs.clear();
  seen.clear();
  joinedAt.clear();
  waitingBefore = new Set();
  initialFlushDone = false;
  chatsDirty = false;
  dirtyMsgs.clear();
  chats.value = [];
  folderState.value = NO_FOLDERS;
  chatTab.value = '';
  toasts.value = [];
  runLockCleanup();
}

export function wire(e: Engine): void {
  e.subscribe((type, p) => {
    switch (type) {
      case 'chats':
      case 'keyChange':
      case 'newMemberPending':
        chatsDirty = true;
        schedule();
        break;
      case 'messages': {
        const m = p as { chatId: string; change: 'added' | 'updated' | 'status' };
        let s = dirtyMsgs.get(m.chatId);
        if (!s) dirtyMsgs.set(m.chatId, (s = new Set()));
        s.add(m.change);
        chatsDirty = true; // previews / unread / ticks of the last message
        schedule();
        break;
      }
      case 'catchUp': {
        const next = nextCatchingUp(catchingUp.peek(), (p as { outstanding: number }).outstanding);
        if (next !== catchingUp.peek()) catchingUp.value = next;
        break;
      }
      case 'connection': {
        const c = p as { state: ConnectionState; failures?: number; lastFailure?: ConnDiag['lastFailure'] };
        connection.value = c.state;
        const f = c.failures ?? 0;
        const l = c.lastFailure ?? null;
        if (f !== connectionDiag.peek().failures || l !== connectionDiag.peek().lastFailure) connectionDiag.value = { failures: f, lastFailure: l };
        presenceVersion.value++;
        break;
      }
      case 'presence':
      case 'typing':
        presenceVersion.value++;
        break;
      case 'tabState':
        tabState.value = (p as { state: 'active' | 'passive' | 'unsupported' }).state;
        // another tab took over: this tab's Shell is gone, so decrypted media, audio, chat titles and previews must not stay behind
        // (a later takeover back reloads the state from the store and rebuilds the list)
        if (tabState.value !== 'active') lockCleanup();
        chatsDirty = true; // promoted: state was reloaded from the store
        if (tabState.value === 'active') refreshFolders();
        schedule();
        break;
      case 'accountGone':
        accountGone.value = (p as { reason: 'missing' | 'disabled' | 'moved' | null }).reason;
        break;
      case 'session':
        if ((p as { state: string }).state === 'locked') {
          boot.value = 'locked';
          lockCleanup();
        }
        break;
      case 'chatFolders':
        refreshFolders();
        break;
      case 'chatDeleted':
        goneChats.add((p as { chatId: string }).chatId);
        chatsDirty = true;
        schedule();
        break;
      case 'removed': {
        chatsDirty = true;
        schedule();
        toast(t('chat.removedToast'));
        const r = parse(path.value);
        if ('chatId' in r && r.chatId === (p as { chatId: string }).chatId) navigate('/', { replace: true });
        break;
      }
    }
  });
}

export async function startEngine(): Promise<void> {
  if (engine.sessionState === 'ready') {
    tabState.value = engine.tabState;
    accountGone.value = engine.accountGone;
    boot.value = 'ready';
    appLock.value = { enabled: engine.appLockEnabled };
    await engine.start();
    tabState.value = engine.tabState;
    refreshFolders();
    chatsDirty = true;
    schedule();
  }
}

export async function bootstrap(): Promise<void> {
  loadEraseNote();
  entry.value = readEntry();
  openedWith = entry.value;
  urlInvite.value = entry.value.kind === 'invite' ? entry.value.value : null;
  // the secret fragment must not linger in the address bar / history
  if (location.hash) history.replaceState({ depth: 0 }, '', location.pathname);
  const store = await openIdbStore('chat');
  engine = await Engine.create({ store, appVersion: { tag: APP_VERSION, build: APP_BUILD }, decrypt: createDefaultDecryptBackend() });
  wire(engine);
  tabState.value = engine.tabState;
  appLock.value = { enabled: engine.appLockEnabled };
  const s = engine.sessionState;
  if (s !== 'unregistered' && entry.value.kind === 'restore') {
    // a restore link is for a NEW device: drop the token from memory and the address bar, say so calmly
    clearEntry('/');
    toast(t('rec.link.registered'));
  }
  if (s === 'unregistered') boot.value = 'onboarding';
  else if (s === 'locked') boot.value = 'locked';
  else {
    chats.value = mergeChats([], engine.listChats());
    await startEngine();
    chats.value = mergeChats(chats.value, engine.listChats());
  }
}

/** Throws EngineError WRONG_PASSPHRASE / LOCK_THROTTLED (see app/applock.ts::tryUnlock for the UI mapping). */
export async function unlock(pass: string): Promise<void> {
  await engine.unlock(pass);
  chats.value = mergeChats(chats.value, engine.listChats());
  await startEngine();
}

/** Unlock with the enrolled passkey. Same follow-up as `unlock`: the chat list is merged and the engine is STARTED (sync, WebSocket, presence, outbox); without it the app shows chats but sends nothing. */
export async function unlockWithPasskey(): Promise<void> {
  await engine.unlockWithPasskey();
  chats.value = mergeChats(chats.value, engine.listChats());
  await startEngine();
}

/** After onboarding succeeds. */
export async function onboarded(): Promise<void> {
  openedWith = { kind: 'none', value: '' }; // the setup/invite link is consumed: "Start over" must never reopen it
  appLock.value = { enabled: engine.appLockEnabled };
  chats.value = mergeChats([], engine.listChats());
  await startEngine();
}


/** Engine mutators may throw synchronously (PASSIVE_TAB, bad arguments): always get a promise. */
export const attempt = <T>(fn: () => Promise<T> | T): Promise<T> => new Promise<T>((resolve, reject) => {
  try {
    resolve(fn());
  } catch (e) {
    reject(e);
  }
});
