/**
 * Chat row actions: a small menu (right-click, Menu key, long-press) with "Archive" / "Move to chats" and "Delete chat", and the
 * confirmation dialog behind "Delete chat" (Cancel is focused first). Same a11y pattern as features/messages/actions.tsx:
 * role=menu, focus moves in, Escape closes and gives the focus back, outside click / scroll / Tab close it.
 */
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { onLock } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { EngineError } from '../../engine';
import { t } from '../../i18n';
import '../messages/menu.css';
import { MenuScrim, type Rect } from '../../ui/MenuScrim';
import { usePresence } from '../../ui/motion';
import { openOverlay } from '../../ui/overlays';
import { archiveChat, unarchiveChat } from './archive';
import { ar } from './archiveStrings';
import { holdState } from './pinDrag';
import { movePinned, pinChatHere, pinnedIds, shownPins, unpinChatHere } from './folders';
import { fs } from './foldersStrings';
import { IconArchive, IconChevron, IconPin, IconTrash, IconUnpin } from '../../ui/Icons';
import type { ComponentChildren } from 'preact';

interface MenuState {
  chat: ChatSummary;
  x: number;
  y: number;
  /** Where focus returns to when the menu closes. */
  opener: HTMLElement | null;
  /** Viewport rectangle of the chat row (left undimmed by the scrim). */
  target: Rect | null;
}
export const rowMenu = signal<MenuState | null>(null);
onLock(() => (rowMenu.value = null)); // holds a chat summary (title, preview)

export function openRowMenu(chat: ChatSummary, at: { x: number; y: number }, opener: HTMLElement | null): void {
  const r = opener?.getBoundingClientRect();
  rowMenu.value = { chat, x: at.x, y: at.y, opener, target: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null };
}
export function closeRowMenu(restoreFocus: boolean): void {
  const m = rowMenu.peek();
  if (!m) return;
  rowMenu.value = null;
  if (restoreFocus) m.opener?.focus({ preventScroll: true });
}

const LONG_PRESS_MS = 500;
const MOVE_PX = 10;

/** Props for a chat row element: right-click / Menu key and long-press (touch, pen) open the menu. */
export function useRowGestures(chat: ChatSummary) {
  const st = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean }>({ x: 0, y: 0, fired: false });
  const stop = () => clearTimeout(st.current.timer);
  useEffect(() => stop, []);
  return {
    onContextMenu(e: MouseEvent) {
      e.preventDefault();
      if (holdState.armed) return; // a pinned row is held for dragging: the menu opens on release
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      const fromKeyboard = e.clientX === 0 && e.clientY === 0;
      openRowMenu(chat, fromKeyboard ? { x: r.left + 16, y: r.bottom } : { x: e.clientX, y: e.clientY }, el);
    },
    onPointerDown(e: PointerEvent) {
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      stop();
      const el = e.currentTarget as HTMLElement;
      st.current.fired = false;
      st.current.x = e.clientX;
      st.current.y = e.clientY;
      st.current.timer = setTimeout(() => {
        if (holdState.armed) return; // the hold armed the drag of a pinned row (pinDrag.ts)
        st.current.fired = true;
        openRowMenu(chat, { x: st.current.x, y: st.current.y }, el);
      }, LONG_PRESS_MS);
    },
    onPointerMove(e: PointerEvent) {
      if (Math.abs(e.clientX - st.current.x) > MOVE_PX || Math.abs(e.clientY - st.current.y) > MOVE_PX) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    /** The click that follows a long press must not open the chat underneath. */
    onClickCapture(e: MouseEvent) {
      if (!st.current.fired) return;
      st.current.fired = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

// ---- delete confirmation -------------------------------------------------------------------------------------------

export function openDeleteChatDialog(chat: ChatSummary, opener: HTMLElement | null): void {
  openOverlay({
    id: 'delete-chat',
    kind: 'dialog',
    label: chat.state === 'active' ? ar('delTitleActive') : ar('delTitleClosed'),
    render: (close) => <DeleteChatDialog chatId={chat.chatId} active={chat.state === 'active'} close={close} />,
    onClose: () => {
      setTimeout(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      }, 0);
    },
  });
}

export function DeleteChatDialog({ chatId, active, close }: { chatId: string; active: boolean; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0); // after the overlay layer took focus
    return () => clearTimeout(id);
  }, []);
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await engine.deleteChat(chatId);
      if (r === 'deleted' || r === 'not-found') {
        close(); // the route of a deleted chat is left by the shell (see app/Shell.tsx), whatever order the history pops arrive in
        return;
      }
      setErr(r === 'offline' ? ar('errOffline') : ar('errFailed'));
    } catch (e) {
      setErr(e instanceof EngineError && e.code === 'OFFLINE' ? ar('errOffline') : ar('errFailed'));
    }
    setBusy(false);
  };
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{active ? ar('delTitleActive') : ar('delTitleClosed')}</h3>
        <p>{active ? ar('delBodyActive') : ar('delBodyClosed')}</p>
        {err && (
          <p class="error" role="alert">
            {err}
          </p>
        )}
        <div class="stack">
          <button type="button" class="btn danger" disabled={busy} onClick={() => void run()}>
            {active ? ar('delOkActive') : ar('delOkClosed')}
          </button>
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- menu ------------------------------------------------------------------------------------------------------------

const MENU_W = 216;

export function RowMenuHost() {
  const m = rowMenu.value;
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(m); // drawn while the menu animates out
  if (m) last.current = m;
  const pres = usePresence(!!m, 120);
  useLayoutEffect(() => {
    // the menu is only a picture while it animates out: it must not keep the focus (a later focus restore would land on a vanishing item)
    const f = document.activeElement as HTMLElement | null;
    if (!m && f && ref.current?.contains(f)) f.blur();
  }, [m]);
  useEffect(() => {
    if (!m) return;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) closeRowMenu(false);
    };
    const away = () => closeRowMenu(false);
    addEventListener('pointerdown', outside, true);
    addEventListener('scroll', away, true);
    addEventListener('resize', away);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('scroll', away, true);
      removeEventListener('resize', away);
    };
  }, [m]);
  const closing = !m;
  const shown = m ?? last.current;
  if (!pres.mounted || !shown) return null;
  const { chat } = shown;
  const items: { key: string; label: string; icon: ComponentChildren; danger?: boolean; run: () => void }[] = [];
  if (chat.state === 'active' && !chat.archived) {
    const pinned = pinnedIds.peek().has(chat.chatId);
    items.push(pinned ? { key: 'unpin', label: fs('unpin'), icon: <IconUnpin />, run: () => void unpinChatHere(chat.chatId) } : { key: 'pin', label: fs('pin'), icon: <IconPin />, run: () => void pinChatHere(chat.chatId) });
  }
  const sp = shownPins.peek();
  const at = sp.indexOf(chat.chatId);
  if (at >= 0 && sp.length > 1) {
    if (at > 0) items.push({ key: 'up', label: fs('up'), icon: <IconChevron class="icon-up" />, run: () => void movePinned(chat.chatId, at - 1) });
    if (at < sp.length - 1) items.push({ key: 'down', label: fs('down'), icon: <IconChevron class="icon-down" />, run: () => void movePinned(chat.chatId, at + 1) });
  }
  if (chat.state === 'active') items.push(chat.archived ? { key: 'unarchive', label: ar('unarchive'), icon: <IconArchive />, run: () => void unarchiveChat(chat.chatId) } : { key: 'archive', label: ar('archive'), icon: <IconArchive />, run: () => void archiveChat(chat.chatId) });
  items.push({ key: 'delete', label: ar('del'), icon: <IconTrash />, danger: true, run: () => openDeleteChatDialog(chat, shown.opener) });
  const h = items.length * 40 + 12;
  const left = Math.max(8, Math.min(shown.x, innerWidth - MENU_W - 8));
  const top = Math.max(8, Math.min(shown.y, innerHeight - h - 8));
  // grows from the pointer / long-press point
  const origin = `${Math.max(0, Math.min(shown.x - left, MENU_W))}px ${Math.max(0, Math.min(shown.y - top, h))}px`;
  const move = (dir: 1 | -1) => {
    const els = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + dir + els.length) % els.length]?.focus({ preventScroll: true });
  };
  return (
    <>
    <MenuScrim rect={shown.target} phase={pres.phase} radius={12} />
    <div
      ref={ref}
      class="msg-menu row-menu rm-fade"
      data-phase={pres.phase}
      onAnimationEnd={pres.onAnimationEnd}
      {...(closing ? ({ 'aria-hidden': 'true', inert: '' } as object) : { role: 'menu', 'aria-label': ar('actions') })}
      style={{ left: `${left}px`, top: `${top}px`, transformOrigin: origin }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeRowMenu(true);
        } else if (e.key === 'Tab') closeRowMenu(false);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(e.key === 'ArrowDown' ? 1 : -1);
        }
      }}
    >
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          role="menuitem"
          class={`msg-menu-item${it.danger ? '' : ' plain'}`}
          onClick={() => {
            closeRowMenu(false);
            it.run();
          }}
        >
          {it.icon}
          <span>{it.label}</span>
        </button>
      ))}
    </div>
    </>
  );
}
