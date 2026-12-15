import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine, onChatMessages } from '../../app/state';
import { dayLabel } from '../../app/format';
import { EngineError, type ChatSummary, type MessageView } from '../../engine';
import { lang, t } from '../../i18n';
import { IconDown } from '../../ui/Icons';
import { VirtualList, type VListApi, type VListViewport } from '../../ui/VirtualList';
import { Bubble, sameMessage } from './Bubble';
import { overlays } from '../../ui/overlays';
import { toast } from '../../app/toast';
import { Lazy } from '../../ui/Lazy';
import { reducedMotion } from '../../ui/motion';
import { canAct, closeMenu, menu } from './actions';
import { type Item, buildItems } from './grouping';
import { registerJumper } from './reply';
import { picker } from './reactions';
import { GroupPhotoNote } from './GroupPhotoNote';
import { ms } from './strings';
import { clearSelection, isSelecting, justStarted, pruneSelection, toggleSelect } from './selection';

const loadPinNote = () => import('../pins/PinNote');
const loadReactionPicker = () => import('./ReactionPicker');
const loadMenuHost = () => import('./menuHost');
const loadNote = () => import('../wallpaper/Note'); // one function: Lazy caches the chunk per `load`, so rows re-mounted by scrolling render at once

const PAGE = 40;
const WINDOW = 80;

/**
 * Merges the freshest page into the rows already held. Cost is O(page + rows newer than the page start), never O(all rows held): the rows older
 * than the page are kept untouched (found by walking back from the end; `prev` is ascending by seq with unsequenced outbox rows at the tail).
 */
export function mergeLatest(prev: MessageView[], page: MessageView[]): { list: MessageView[]; added: MessageView[] } {
  const firstSeq = page.find((m) => m.seq !== null)?.seq ?? undefined;
  let cut = prev.length;
  while (cut > 0) {
    const m = prev[cut - 1]!;
    if (m.seq !== null && firstSeq !== undefined && m.seq < firstSeq) break;
    if (m.seq !== null && firstSeq === undefined) break;
    cut--;
  }
  const tail = prev.slice(cut);
  const byKey = new Map(tail.map((m) => [m.key, m] as const));
  const ids = new Set(tail.map((m) => m.clientMsgId));
  const added: MessageView[] = [];
  const list = page.map((m) => {
    if (!byKey.has(m.key) && !ids.has(m.clientMsgId)) added.push(m);
    const o = byKey.get(m.key);
    return o && sameMessage(o, m) ? o : m;
  });
  return { list: cut ? [...prev.slice(0, cut), ...list] : list, added };
}

/** Memory bound: above this many rows, a list that sits at the bottom drops the far-above ones (they come back through the older-page loader). */
export const MAX_ROWS = 600;
export const KEEP_ROWS = 400;
/** The rows to keep, or `prev` itself when nothing needs dropping. Only sequenced history is dropped from the front; the cut never splits the tail. */
export function trimOld(prev: MessageView[], max = MAX_ROWS, keep = KEEP_ROWS): MessageView[] {
  if (prev.length <= max) return prev;
  let from = prev.length - keep;
  while (from < prev.length && prev[from]!.seq === null) from++; // start at a sequenced row: the older loader pages from the first held seq
  return from >= prev.length ? prev : prev.slice(from);
}

const isItem = (i: Item): i is Extract<Item, { t: 'msg' }> => i.t === 'msg';

export function MessageList({ chat, apiRef, active = true }: { chat: ChatSummary; apiRef: { current: VListApi | null }; active?: boolean }) {
  const chatId = chat.chatId;
  const [messages, setMessages] = useState<MessageView[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [unreadFrom, setUnreadFrom] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [live, setLive] = useState('');
  const fresh = useRef(new Set<string>());
  const loadingOlder = useRef(false);
  const reported = useRef(0);
  const initialUnread = useRef(chat.unread);
  const loaded = useRef(false);
  const unreadRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const scrollToUnread = useRef(false);
  const msgsRef = useRef<MessageView[]>([]);
  msgsRef.current = messages ?? [];
  void lang.value;

  // initial load + live refresh (coalesced: one in flight, one queued)
  useEffect(() => {
    let alive = true;
    let busy = false;
    let again = false;
    loaded.current = false;
    reported.current = 0;
    const refresh = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const page = await engine.loadLatest(chatId, loaded.current ? WINDOW : 50);
        if (!alive) return;
        if (!loaded.current) {
          loaded.current = true;
          setMessages(page.messages);
          setHasMore(page.hasMore);
          const u = initialUnread.current;
          if (u > 0) {
            const inc = page.messages.filter((m) => !m.outgoing && m.seq !== null && !m.deleted && !['meta', 'profile', 'member_add', 'pin'].includes(m.kind));
            const first = inc[Math.max(0, inc.length - u)];
            if (first) {
              setUnreadFrom(first.key);
              unreadRef.current = true;
            }
          }
        } else {
          const { list, added } = mergeLatest(msgsRef.current, page.messages);
          if (added.length) {
            for (const m of added) {
              const k = m.outgoing ? `o:${m.clientMsgId}` : m.key;
              fresh.current.add(k);
              setTimeout(() => fresh.current.delete(k), 700);
            }
            // messages that arrive while the window is hidden or another screen covers this chat are unread when the user returns: mark the first one and show the list from there
            const firstIn = added.find((m) => !m.outgoing && m.seq !== null && !m.deleted && !['meta', 'profile', 'member_add', 'reaction', 'pin'].includes(m.kind));
            if (firstIn && !unreadRef.current && (!activeRef.current || (typeof document !== 'undefined' && document.visibilityState === 'hidden'))) {
              unreadRef.current = true;
              setUnreadFrom(firstIn.key);
              scrollToUnread.current = true;
            }
            const lastIn = [...added].reverse().find((m) => !m.outgoing && m.kind === 'text' && m.state === 'ok');
            const txt = (lastIn?.body as { text?: string } | null)?.text;
            if (txt) setLive(txt);
          }
          setMessages(list);
          if (!msgsRef.current.some((m) => m.seq !== null)) setHasMore(page.hasMore);
        }
      } catch (e) {
        if (!(e instanceof EngineError && e.code === 'NOT_FOUND')) throw e; // the chat was deleted on this device while a refresh was in flight
      } finally {
        busy = false;
        if (again && alive) {
          again = false;
          void refresh();
        }
      }
    };
    void refresh();
    const off = onChatMessages(chatId, () => void refresh());
    // rows older than the refreshed window are kept from earlier pages: patch them when they are deleted
    const offDel = engine.subscribe((type, p) => {
      if (type === 'error') {
        const e = p as { code: string; chatId?: string };
        if (e.code === 'REACTION_FAILED' && (!e.chatId || e.chatId === chatId)) toast(ms('rxFail'));
        return;
      }
      if (type === 'reactions') {
        // re-read the target messages we hold (also rows older than the refreshed window); ids we do not hold (a hidden reaction row) are ignored
        const r = p as { chatId: string; clientMsgIds: string[] };
        if (r.chatId !== chatId) return;
        for (const id of r.clientMsgIds) {
          if (!msgsRef.current.some((m) => m.clientMsgId === id)) continue;
          void engine
            .findMessage(chatId, id)
            .then((v) => {
              if (!alive || !v) return;
              setMessages((prev) => prev && prev.map((m) => (m.clientMsgId === id && !sameMessage(m, v) ? { ...v, key: m.key } : m)));
            })
            .catch(() => undefined);
        }
        return;
      }
      if (type !== 'deleted') return;
      const d = p as { chatId: string; mode: 'me' | 'all'; clientMsgIds: string[] };
      if (d.chatId !== chatId) return;
      closeMenu(false);
      setLive(''); // the screen-reader announcement holds the last incoming text: it must not outlive a delete
      const gone = new Set(d.clientMsgIds);
      setMessages((prev) => prev && (d.mode === 'me' ? prev.filter((m) => !gone.has(m.clientMsgId)) : prev.map((m) => (gone.has(m.clientMsgId) ? { ...m, kind: 'unknown', body: null, deleted: true } : m))));
    });
    return () => {
      alive = false;
      off();
      offDel();
      closeMenu(false);
      clearSelection(chatId);
    };
  }, [chatId]);

  const items = useMemo(() => (messages ? buildItems(messages, { unreadFromKey: unreadFrom, direct: chat.kind === 'direct' }) : []), [messages, unreadFrom, chat.kind]);
  const names = useMemo(() => new Map(chat.members.map((m) => [m.userId, m.name ?? ''] as const)), [chat.members]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    if (!scrollToUnread.current || !items.some((i) => i.t === 'unread')) return;
    scrollToUnread.current = false;
    const go = () => {
      if (!menu.value) apiRef.current?.scrollToKey('unread', 48); // never under a menu the user has just opened
    };
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return go();
    // a hidden page does not run animation frames: scroll when it comes back
    const onShow = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', onShow);
      go();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [items]);

  // ---- jump to a quoted message (reply quote tap): scroll there, loading the gap of older pages first when it is outside the window ----
  const pendingJump = useRef<{ key: string; cmid: string } | null>(null);
  const reveal = (key: string, cmid: string) => {
    const find = () => [...document.querySelectorAll<HTMLElement>('.msglist [data-cmid]')].find((x) => x.dataset.cmid === cmid);
    // a target that is already drawn (near the viewport) is scrolled to smoothly; one that was just loaded (or is not drawn) is placed at once
    const here = find();
    const sc = here?.closest<HTMLElement>('.vl');
    if (here && sc && typeof sc.scrollBy === 'function') {
      const delta = here.getBoundingClientRect().top - sc.getBoundingClientRect().top - 96;
      sc.scrollBy({ top: delta, behavior: reducedMotion() ? 'auto' : 'smooth' });
    } else apiRef.current?.scrollToKey(key, 96);
    let frames = 0;
    const flash = () => {
      const el = find();
      if (el) {
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1900);
      } else if (++frames < 40) requestAnimationFrame(flash);
    };
    requestAnimationFrame(flash);
  };
  const jumpGen = useRef(0); // bumped on unmount / chat switch: a jump still loading pages must stop and touch nothing
  const jump = async (cmid: string): Promise<boolean> => {
    const g = jumpGen.current;
    const inList = msgsRef.current.find((m) => m.clientMsgId === cmid && !m.deleted);
    if (inList) {
      reveal(inList.key, cmid);
      return true;
    }
    const v = await engine.findMessage(chatId, cmid).catch(() => null);
    if (g !== jumpGen.current) return false;
    if (!v || v.deleted || v.seq === null) return false;
    const first = msgsRef.current.find((m) => m.seq !== null)?.seq ?? null;
    if (first === null || v.seq >= first) return false;
    let before: number = first;
    let acc: MessageView[] = [];
    let more = true;
    // at most 12 x 500 rows: bounded work for a reply to something very old
    for (let i = 0; i < 12 && before > v.seq && more; i++) {
      const p = await engine.loadBefore(chatId, before, Math.min(500, before - v.seq + 20)).catch(() => null);
      if (g !== jumpGen.current) return false;
      const head = p?.messages.find((m) => m.seq !== null);
      if (!p || !head) break;
      acc = [...p.messages, ...acc];
      more = p.hasMore;
      before = head.seq!;
    }
    const target = acc.find((m) => m.clientMsgId === cmid);
    if (!target) return false;
    const have = new Set(msgsRef.current.map((m) => m.key));
    pendingJump.current = { key: target.key, cmid };
    setHasMore(more);
    setMessages([...acc.filter((m) => !have.has(m.key)), ...msgsRef.current]);
    return true;
  };
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  useEffect(() => {
    const off = registerJumper(chatId, (id) => jumpRef.current(id));
    return () => {
      jumpGen.current++;
      pendingJump.current = null;
      off();
    };
  }, [chatId]);
  useEffect(() => {
    const j = pendingJump.current;
    if (!j || !items.some((i) => isItem(i) && i.msg.key === j.key)) return;
    pendingJump.current = null;
    reveal(j.key, j.cmid);
  }, [items]);

  const rootEl = useRef<HTMLDivElement | null>(null);
  const atEnd = useRef(true);
  // a list opens at the bottom: the last bubble must not be blurred before the first viewport report, and the mark must not outlive the list (chat switch / unmount)
  const stageEl = useRef<Element | null>(null);
  const setRoot = useCallback((el: HTMLDivElement | null) => {
    rootEl.current = el;
    if (el) {
      atEnd.current = true;
      stageEl.current = el.closest('.chat-stage');
      stageEl.current?.setAttribute('data-at-bottom', '');
    } else {
      stageEl.current?.removeAttribute('data-at-bottom');
      stageEl.current = null;
    }
  }, []); // stable: a changing ref callback would reset the mark on every render
  const onViewport = (v: VListViewport) => {
    setAtBottom(v.atBottom);
    // the composer's blur ramp is off while the list sits at the very bottom (the last bubble stays crisp); hysteresis: off at <= 2 px, back on above 10 px
    const end = atEnd.current ? v.gap <= 10 : v.gap <= 2;
    atEnd.current = end;
    const stage = rootEl.current?.closest('.chat-stage');
    if (stage) {
      if (end) stage.setAttribute('data-at-bottom', '');
      else stage.removeAttribute('data-at-bottom');
    }
    const its = itemsRef.current;
    // read cursor: highest sequenced message in view
    for (let i = Math.min(v.last, its.length - 1); i >= v.first && i >= 0; i--) {
      const it = its[i]!;
      if (isItem(it) && it.msg.seq !== null) {
        if (it.msg.seq > reported.current) {
          reported.current = it.msg.seq;
          engine.reportViewed(chatId, it.msg.seq);
        }
        break;
      }
    }
    // older page near the top
    if (v.first <= 6 && hasMore && !loadingOlder.current) {
      const firstSeq = msgsRef.current.find((m) => m.seq !== null)?.seq ?? undefined;
      if (firstSeq !== undefined) {
        loadingOlder.current = true;
        engine
          .loadBefore(chatId, firstSeq, PAGE)
          .then((p) => {
            const have = new Set(msgsRef.current.map((m) => m.key));
            setMessages([...p.messages.filter((m) => !have.has(m.key)), ...msgsRef.current]);
            setHasMore(p.hasMore);
          })
          .catch(() => undefined)
          .finally(() => {
            loadingOlder.current = false;
          });
      }
    }
  };

  const selecting = isSelecting(chatId);
  // bounded memory: a list parked at the bottom drops its far-above rows (not while selecting, jumping, or when the user is reading history)
  useEffect(() => {
    if (!messages || !atBottom || selecting || pendingJump.current) return;
    const kept = trimOld(messages);
    if (kept === messages) return;
    setMessages(kept);
    setHasMore(true);
  }, [messages, atBottom, selecting]);
  // selection mode: a click anywhere on a message row toggles it and nothing else happens (no link, viewer, retry, quote jump)
  const onPick = (e: MouseEvent) => {
    if (!isSelecting(chatId)) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('.vl-row');
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    if (justStarted()) return;
    const cmid = row.querySelector<HTMLElement>('.msg[data-cmid]')?.dataset.cmid;
    const m = cmid ? msgsRef.current.find((x) => x.clientMsgId === cmid) : undefined;
    if (m && canAct(m)) toggleSelect(m, { range: e.shiftKey, ordered: msgsRef.current.filter(canAct) });
  };
  useEffect(() => {
    if (messages) pruneSelection(chatId, messages); // deleted (here or elsewhere) rows leave the selection
  }, [messages, chatId]);
  useEffect(() => {
    if (!selecting) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !overlays.peek().length) clearSelection(chatId);
    };
    addEventListener('keydown', esc, true);
    return () => removeEventListener('keydown', esc, true);
  }, [selecting, chatId]);

  const onClick = (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-retry]');
    if (el) void engine.retrySend(el.dataset.retry!);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-retry]');
    if (el) {
      e.preventDefault();
      void engine.retrySend(el.dataset.retry!);
    }
  };

  if (!messages) return <div class="vl" />;
  const initial = unreadFrom ? ({ key: 'unread', offset: 48 } as const) : 'bottom';
  return (
    <div ref={setRoot} class={selecting ? 'msglist selecting' : 'msglist'} onClickCapture={onPick} onClick={onClick} onKeyDown={onKey}>
      <VirtualList<Item>
        key={chatId}
        items={items}
        keyOf={(i) => i.key}
        initial={initial}
        apiRef={apiRef}
        onViewport={onViewport}
        isHeader={(i) => i.t === 'date'}
        label={chat.title ?? t('chats.untitled')}
        render={(it) => {
          if (it.t === 'date') return <div class="date"><span>{dayLabel(it.ts)}</span></div>;
          if (it.t === 'unread') return <div class="unread-div"><span>{t('msg.new')}</span></div>;
          if (it.msg.kind === 'pin') return <Lazy load={loadPinNote} pick={(m) => m.PinNote} msg={it.msg} />;
          if (it.msg.kind === 'gphoto') return <GroupPhotoNote msg={it.msg} />;
          if (it.msg.kind === 'wallpaper') return <Lazy load={loadNote} pick={(m) => m.WallpaperNote} msg={it.msg} />;
          const sender = chat.kind === 'group' && it.first && !it.msg.outgoing ? names.get(it.msg.senderUserId) || null : null;
          return <Bubble msg={it.msg} first={it.first} last={it.last} fresh={fresh.current.has(it.key)} sender={sender} locale={lang.value} />;
        }}
      />
      {!atBottom && (
        <button type="button" class="jump" aria-label={t('chat.jump')} onClick={() => apiRef.current?.scrollToBottom(true)}>
          <IconDown />
          {chat.unread > 0 && <span class="badge">{chat.unread > 99 ? '99+' : chat.unread}</span>}
        </button>
      )}
      {picker.value && <Lazy load={loadReactionPicker} pick={(m) => m.ReactionPicker} />}
      {menu.value && <Lazy load={loadMenuHost} pick={(m) => m.MessageMenuHost} />}
      <div class="sr-only" role="status" aria-live="polite">
        {live}
      </div>
    </div>
  );
}
