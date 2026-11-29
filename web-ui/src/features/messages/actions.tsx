/**
 * Message actions: a small menu (right-click, long-press, or the always-reachable "..." button) with one item, "Delete",
 * and the confirmation dialog behind it (Cancel is focused first). See docs/UX.md "Message actions".
 */
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { DELETABLE, type MessageView, mediaIdsOf } from '../../engine';
import { t } from '../../i18n';
import { openOverlay } from '../../ui/overlays';

/** Own or received text / photo / file / voice message that is stored (has a seq) and not already deleted. Calls, system rows, tombstones: no actions. */
export const canAct = (m: MessageView): boolean => m.seq !== null && m.state === 'ok' && !m.deleted && DELETABLE.has(m.kind);

interface MenuState {
  msg: MessageView;
  x: number;
  y: number;
  /** Where focus returns to when the menu closes. */
  opener: HTMLElement | null;
}
export const menu = signal<MenuState | null>(null);

export function openMenu(msg: MessageView, at: { x: number; y: number }, opener: HTMLElement | null): void {
  menu.value = { msg, x: at.x, y: at.y, opener };
}
export function closeMenu(restoreFocus: boolean): void {
  const m = menu.peek();
  if (!m) return;
  menu.value = null;
  if (restoreFocus) m.opener?.focus({ preventScroll: true });
}

const LONG_PRESS_MS = 500;
const MOVE_PX = 10;
const rowButton = (el: Element | null): HTMLElement | null => el?.closest('.msg')?.querySelector<HTMLElement>('.msg-more') ?? null;

/** Props for the bubble element: right-click / Menu key and long-press (touch, pen) open the menu. */
export function useBubbleGestures(msg: MessageView, enabled: boolean) {
  const st = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean }>({ x: 0, y: 0, fired: false });
  const stop = () => clearTimeout(st.current.timer);
  useEffect(() => stop, []);
  if (!enabled) return {};
  return {
    onContextMenu(e: MouseEvent) {
      if ((e.target as HTMLElement).closest('a')) return; // links keep the browser's own menu
      e.preventDefault();
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      const fromKeyboard = e.clientX === 0 && e.clientY === 0;
      openMenu(msg, fromKeyboard ? { x: r.left + 16, y: r.bottom } : { x: e.clientX, y: e.clientY }, rowButton(el));
    },
    onPointerDown(e: PointerEvent) {
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      stop();
      const el = e.currentTarget as HTMLElement;
      st.current.fired = false;
      st.current.x = e.clientX;
      st.current.y = e.clientY;
      st.current.timer = setTimeout(() => {
        st.current.fired = true;
        openMenu(msg, { x: st.current.x, y: st.current.y }, rowButton(el));
      }, LONG_PRESS_MS);
    },
    onPointerMove(e: PointerEvent) {
      if (Math.abs(e.clientX - st.current.x) > MOVE_PX || Math.abs(e.clientY - st.current.y) > MOVE_PX) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    /** The click that follows a long press must not open a link / photo underneath. */
    onClickCapture(e: MouseEvent) {
      if (!st.current.fired) return;
      st.current.fired = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

export function openDeleteDialog(msg: MessageView, opener: HTMLElement | null): void {
  const everyone = msg.outgoing && engine.getChat(msg.chatId)?.state === 'active';
  openOverlay({
    id: 'delete-message',
    label: t('msg.del.title'),
    render: (close) => <DeleteDialog msg={msg} everyone={everyone} close={close} />,
    onClose: () => {
      setTimeout(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      }, 0);
    },
  });
}

export function DeleteDialog({ msg, everyone, close }: { msg: MessageView; everyone: boolean; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0); // after the overlay layer took focus
    return () => clearTimeout(id);
  }, []);
  const run = async (forEveryone: boolean) => {
    setBusy(true);
    try {
      const [r] = forEveryone ? await engine.deleteMessagesForEveryone(msg.chatId, [msg.clientMsgId]) : await engine.deleteMessagesForMe(msg.chatId, [msg.clientMsgId]);
      if (r?.outcome !== 'deleted' && r?.outcome !== 'not-found') throw new Error(r?.outcome);
      // best effort: the uploader asks the server to drop the encrypted blobs too; failure changes nothing
      if (forEveryone) for (const id of mediaIdsOf(msg.body)) void fetch(`/api/media/${id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => undefined);
      close();
    } catch {
      toast(t('msg.del.fail'));
      setBusy(false);
    }
  };
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{t('msg.del.title')}</h3>
        <div class="stack">
          {everyone ? (
            <>
              <button type="button" class="btn danger" disabled={busy} onClick={() => void run(true)}>
                {t('msg.del.everyone')}
              </button>
              <button type="button" class="btn secondary" disabled={busy} onClick={() => void run(false)}>
                {t('msg.del.onlyMe')}
              </button>
            </>
          ) : (
            <button type="button" class="btn danger" disabled={busy} onClick={() => void run(false)}>
              {t('msg.del.me')}
            </button>
          )}
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

const MENU_W = 220;
const MENU_H = 56;

export function MessageMenuHost() {
  const m = menu.value;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!m) return;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) closeMenu(false);
    };
    const away = () => closeMenu(false);
    addEventListener('pointerdown', outside, true);
    addEventListener('scroll', away, true);
    addEventListener('resize', away);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('scroll', away, true);
      removeEventListener('resize', away);
    };
  }, [m]);
  if (!m) return null;
  const left = Math.max(8, Math.min(m.x, innerWidth - MENU_W - 8));
  const top = Math.max(8, Math.min(m.y, innerHeight - MENU_H - 8));
  return (
    <div
      ref={ref}
      class="msg-menu"
      role="menu"
      aria-label={t('msg.actions')}
      style={{ left: `${left}px`, top: `${top}px` }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeMenu(true);
        } else if (e.key === 'Tab') closeMenu(false);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') e.preventDefault();
      }}
    >
      <button
        type="button"
        role="menuitem"
        class="msg-menu-item"
        onClick={() => {
          closeMenu(false);
          openDeleteDialog(m.msg, m.opener);
        }}
      >
        {t('msg.delete')}
      </button>
    </div>
  );
}
