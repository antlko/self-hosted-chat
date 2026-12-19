/**
 * Message actions: a small menu opened by a single tap (touch, pen), right-click, or the keyboard (Enter / Space / Menu key / Shift+F10 on the focused
 * bubble). The menu itself and the dialogs are in menuHost.tsx (loaded on first use); this file holds the gestures and the open / close state.
 * A long press (touch) starts selection mode instead (selection.ts); a swipe to the right is the shortcut for Reply.
 * See docs/UX.md "Message actions".
 */
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { onLock } from '../../app/lockCleanup';
import { DELETABLE, type MessageView } from '../../engine';
import { canReplyIn, startReply } from './reply';
import { startSelect } from './selection';

/** Own or received text / photo / file / voice message that is stored (has a seq) and not already deleted. Calls, system rows, tombstones: no actions. */
export const canAct = (m: MessageView): boolean => m.seq !== null && m.state === 'ok' && !m.deleted && DELETABLE.has(m.kind);

interface MenuState {
  msg: MessageView;
  x: number;
  y: number;
  /** Where focus returns to when the menu closes. */
  opener: HTMLElement | null;
  /** Keyboard / mouse opens move focus into the menu. A touch tap does not: it would close the on-screen keyboard (and with it resize the screen under the menu). */
  focus: boolean;
  /** Viewport rectangle of the tapped bubble: the menu is placed next to it (below, else above), never on top of it. null: at the pointer (mouse right-click). */
  anchor: { left: number; right: number; top: number; bottom: number } | null;
  /** Viewport rectangle of the bubble the menu belongs to (always set when there is an opener): the scrim leaves it undimmed. */
  target: { left: number; right: number; top: number; bottom: number } | null;
}
export const menu = signal<MenuState | null>(null);
onLock(() => (menu.value = null)); // holds the message the menu was opened on

export function openMenu(msg: MessageView, at: { x: number; y: number }, opener: HTMLElement | null, focus = true, anchored = false): void {
  const r = opener?.getBoundingClientRect();
  const box = r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
  menu.value = { msg, x: at.x, y: at.y, opener, focus, anchor: anchored ? box : null, target: box };
}
export function closeMenu(restoreFocus: boolean): void {
  const m = menu.peek();
  if (!m) return;
  menu.value = null;
  if (restoreFocus) m.opener?.focus({ preventScroll: true });
}

const LONG_PRESS_MS = 500;
const MOVE_PX = 10;
const SWIPE_START_PX = 14;
const SWIPE_DONE_PX = 64;
const SWIPE_EDGE_PX = 24; // the browser's own back swipe starts at the screen edge
/** A tap on these keeps its own meaning (open a link / photo / file, play, jump to the quoted message, retry): it never opens the menu. */
const INTERACTIVE = 'a, button, input, textarea, select, audio, video, [role="button"], [role="slider"], [data-retry], .quote.go';
/** When the menu was last closed by a tap elsewhere: the click that ends that same tap must not open it again on another bubble. */
let outsideAt = -1e9;
export const noteOutsideTap = (): void => {
  outsideAt = performance.now();
};

/**
 * Props for the bubble element: single tap (touch, pen), right-click, Menu key / Enter / Space on the focused bubble open the menu;
 * a long touch press starts selection mode (on a round video it opens the menu, which has Select); a swipe to the right replies. A plain left click with a mouse does nothing.
 */
export function useBubbleGestures(msg: MessageView, enabled: boolean) {
  const st = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean; swipe: boolean; dx: number; pt: string }>({ x: 0, y: 0, fired: false, swipe: false, dx: 0, pt: '' });
  const stop = () => clearTimeout(st.current.timer);
  useEffect(() => stop, []);
  const endSwipe = (el: HTMLElement, commit: boolean) => {
    if (!st.current.swipe) return;
    st.current.swipe = false;
    st.current.fired = true; // the click that may follow must not open a link or photo
    el.style.transform = '';
    el.closest('.msg')?.classList.remove('swiping');
    if (commit && st.current.dx * 0.6 >= SWIPE_DONE_PX * 0.9 && canReplyIn(msg.chatId)) startReply(msg);
  };
  if (!enabled) return {};
  return {
    onContextMenu(e: MouseEvent) {
      if ((e.target as HTMLElement).closest('a')) return; // links keep the browser's own menu
      e.preventDefault();
      if (st.current.pt && st.current.pt !== 'mouse') return; // the long-press "context menu" of a touch screen: that gesture selects (or is handled by the tap)
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      const fromKeyboard = e.clientX === 0 && e.clientY === 0;
      openMenu(msg, fromKeyboard ? { x: r.left + 16, y: r.bottom } : { x: e.clientX, y: e.clientY }, el, true, fromKeyboard);
    },
    onKeyDown(e: KeyboardEvent) {
      if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!(e.key === 'Enter' || e.key === ' ' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
      e.preventDefault();
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      openMenu(msg, { x: msg.outgoing ? r.right - 248 : r.left + 16, y: r.bottom }, el, true, true);
    },
    onPointerDown(e: PointerEvent) {
      st.current.pt = e.pointerType;
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      stop();
      st.current.fired = false;
      st.current.swipe = false;
      st.current.dx = 0;
      st.current.x = e.clientX;
      st.current.y = e.clientY;
      const el = e.currentTarget as HTMLElement;
      // a round video fills its bubble with a play button, so a tap never reaches the menu: a long press there opens the menu (reactions, Select, ...) instead of selection mode
      const onVnote = !!(e.target as HTMLElement).closest?.('.vn');
      st.current.timer = setTimeout(() => {
        st.current.fired = true;
        navigator.vibrate?.(12);
        if (onVnote && el.isConnected) {
          openMenu(msg, { x: st.current.x, y: st.current.y }, el, false, true);
        } else startSelect(msg, true);
      }, LONG_PRESS_MS);
    },
    /** Touch / pen: keep the composer focused (a tabindex'ed bubble would take focus and close the on-screen keyboard). */
    onMouseDown(e: MouseEvent) {
      if (st.current.pt && st.current.pt !== 'mouse') e.preventDefault();
    },
    onPointerMove(e: PointerEvent) {
      if (Math.abs(e.clientX - st.current.x) > MOVE_PX || Math.abs(e.clientY - st.current.y) > MOVE_PX) stop();
      if (e.pointerType === 'mouse' || !canReplyIn(msg.chatId)) return;
      const dx = e.clientX - st.current.x;
      const dy = e.clientY - st.current.y;
      const el = e.currentTarget as HTMLElement;
      if (!st.current.swipe) {
        // a clearly horizontal move to the right, not starting at the screen edge
        if (dx > SWIPE_START_PX && dx > Math.abs(dy) * 2 && st.current.x > SWIPE_EDGE_PX) {
          st.current.swipe = true;
          stop();
          try {
            el.setPointerCapture(e.pointerId);
          } catch {
            /* synthetic or already released pointer */
          }
          el.closest('.msg')?.classList.add('swiping');
        } else return;
      }
      st.current.dx = dx;
      el.style.transform = `translateX(${Math.max(0, Math.min(dx * 0.6, SWIPE_DONE_PX))}px)`;
    },
    onPointerUp(e: PointerEvent) {
      stop();
      endSwipe(e.currentTarget as HTMLElement, true);
    },
    onPointerCancel(e: PointerEvent) {
      stop();
      endSwipe(e.currentTarget as HTMLElement, false);
    },
    /** The click that follows a long press / swipe must not open a link / photo underneath. */
    onClickCapture(e: MouseEvent) {
      if (!st.current.fired) return;
      st.current.fired = false;
      e.preventDefault();
      e.stopPropagation();
    },
    /** A single tap (touch, pen) on the bubble itself. Mouse clicks and clicks on interactive content are left alone. */
    onClick(e: MouseEvent) {
      const pt = st.current.pt;
      st.current.pt = '';
      if (!pt || pt === 'mouse') return;
      if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
      if (typeof getSelection === 'function' && getSelection()?.toString()) return; // the user is selecting text
      if (performance.now() - outsideAt < 400) return;
      openMenu(msg, { x: e.clientX, y: e.clientY }, e.currentTarget as HTMLElement, false, true);
    },
  };
}
