/**
 * The parts of message actions that are only needed once the user opens the menu or a dialog (loaded on demand to keep the initial bundle small):
 * the menu itself, Copy, the delete dialog (one message or a whole selection) and the batch forward / delete entry points of selection mode.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { type MessageView, REACTIONS, mediaIdsOf } from '../../engine';
import { t } from '../../i18n';
import { openOverlay } from '../../ui/overlays';
import { closeMenu, menu, noteOutsideTap } from './actions';
import { myEmoji, react } from './reactions';
import { canReplyIn, forwardFits, forwardable, startReply } from './reply';
import { clearSelection, pickedList, startSelect } from './selection';
import { ms } from './strings';

/** Copies text; resolves false when the browser refused both ways. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the old way */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  const prev = document.activeElement as HTMLElement | null;
  ta.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
    prev?.focus?.({ preventScroll: true });
  }
}
const textOf = (m: MessageView): string | null => {
  const b = m.body as { text?: unknown } | null;
  return m.kind === 'text' && typeof b?.text === 'string' ? b.text : null;
};

/** One message (menu) or a whole selection. `onDone` runs after a successful delete (selection mode leaves). */
export function openDeleteDialog(msgs: MessageView | MessageView[], opener: HTMLElement | null, onDone?: () => void): void {
  const list = Array.isArray(msgs) ? msgs : [msgs];
  if (!list.length) return;
  const everyone = list.every((m) => m.outgoing) && engine.getChat(list[0]!.chatId)?.state === 'active';
  const title = list.length > 1 ? ms('delTitleN', { n: list.length }) : t('msg.del.title');
  openOverlay({
    id: 'delete-message',
    kind: 'dialog',
    label: title,
    render: (close) => <DeleteDialog msgs={list} everyone={everyone} close={close} onDone={onDone} />,
    onClose: () => {
      setTimeout(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      }, 0);
    },
  });
}

export function DeleteDialog({ msgs, everyone, close, onDone }: { msgs: MessageView[]; everyone: boolean; close: () => void; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => cancel.current?.focus(), 0); // after the overlay layer took focus
    return () => clearTimeout(id);
  }, []);
  const run = async (forEveryone: boolean) => {
    setBusy(true);
    try {
      const chatId = msgs[0]!.chatId;
      const ids = msgs.map((m) => m.clientMsgId);
      const rs = forEveryone ? await engine.deleteMessagesForEveryone(chatId, ids) : await engine.deleteMessagesForMe(chatId, ids);
      if (!rs.length || rs.some((r) => r.outcome !== 'deleted' && r.outcome !== 'not-found')) throw new Error('refused');
      // best effort: the uploader asks the server to drop the encrypted blobs too; failure changes nothing
      if (forEveryone) for (const m of msgs) for (const id of mediaIdsOf(m.body)) void fetch(`/api/media/${id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => undefined);
      close();
      onDone?.();
    } catch {
      toast(t('msg.del.fail'));
      setBusy(false);
    }
  };
  return (
    <div class="erase-dialog">
      <div class="card">
        <h3>{msgs.length > 1 ? ms('delTitleN', { n: msgs.length }) : t('msg.del.title')}</h3>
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

/** Forward the whole selection (ascending order); selection mode ends once everything went out. */
export function forwardSelection(opener: HTMLElement | null): void {
  const list = pickedList();
  if (!list.length) return;
  if (!list.every(forwardable)) return void toast(ms('selCantForward'));
  if (!list.every(forwardFits)) return void toast(ms('fwdTooLong'));
  const chatId = list[0]!.chatId;
  void import('./forward').then((f) => f.openForward(list, opener, () => clearSelection(chatId)));
}
export function deleteSelection(opener: HTMLElement | null): void {
  const list = pickedList();
  if (list.length) openDeleteDialog(list, opener, () => clearSelection(list[0]!.chatId));
}

const vv = (): VisualViewport | null => (typeof visualViewport === 'undefined' ? null : visualViewport);
const MENU_W = 264;
const ITEM_H = 48;
/** Height of the reaction row above the action list (44 px + the 6 px gap): added to the clamp height. */
const TOP_ROW_H = 50;

export function MessageMenuHost() {
  const m = menu.value;
  const ref = useRef<HTMLDivElement>(null);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!m) return;
    if (m.focus) ref.current?.querySelector<HTMLElement>('.msg-menu-list [role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) {
        noteOutsideTap();
        closeMenu(false);
      }
    };
    const away = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      closeMenu(false);
    };
    const relayout = () => bump((x) => x + 1); // the on-screen keyboard came or went: stay open, re-clamp
    addEventListener('pointerdown', outside, true);
    addEventListener('scroll', away, true);
    addEventListener('resize', relayout);
    vv()?.addEventListener('resize', relayout);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('scroll', away, true);
      removeEventListener('resize', relayout);
      vv()?.removeEventListener('resize', relayout);
    };
  }, [m]);
  if (!m) return null;
  const text = textOf(m.msg);
  const reply = canReplyIn(m.msg.chatId);
  const fwd = forwardable(m.msg);
  const count = (reply ? 1 : 0) + (text !== null ? 1 : 0) + (fwd ? 1 : 0) + 2;
  const h = count * ITEM_H + 12 + TOP_ROW_H;
  const vw = innerWidth;
  const vh = Math.min(innerHeight, vv()?.height ?? innerHeight); // with the keyboard open the menu stays above it
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  let left = clamp(m.x + MENU_W + 8 > vw ? m.x - MENU_W : m.x, 8, vw - MENU_W - 8);
  let top = clamp(m.y + h + 8 > vh ? m.y - h : m.y, 8, vh - h - 8);
  const a = m.anchor;
  if (a) {
    // next to the bubble, on its side (own messages right, received left): below it when that fits, else above it; the message stays visible
    left = clamp(m.msg.outgoing ? a.right - MENU_W : a.left, 8, vw - MENU_W - 8);
    if (a.bottom + 6 + h + 8 <= vh) top = a.bottom + 6;
    else if (a.top - 6 - h >= 8) top = a.top - 6 - h;
    else top = clamp(vh - h - 8, 8, vh - h - 8); // a bubble as tall as the screen: bottom edge of the viewport
  }
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [])];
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
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const list = items();
          const i = list.indexOf(document.activeElement as HTMLElement);
          list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
        }
      }}
    >
      <div class="msg-menu-react" role="group" aria-label={ms('rxList')}>
        {REACTIONS.map((e) => (
          <button
            key={e}
            type="button"
            role="menuitemcheckbox"
            class={`rx-pick${e === myEmoji(m.msg) ? ' mine' : ''}`}
            aria-checked={e === myEmoji(m.msg)}
            aria-label={ms('rxWith', { e })}
            onClick={() => {
              closeMenu(false);
              react(m.msg, e);
            }}
          >
            {e}
          </button>
        ))}
      </div>
      <div class="msg-menu-list" role="group">
        {reply && (
          <button
            type="button"
            role="menuitem"
            class="msg-menu-item plain"
            onClick={() => {
              closeMenu(false);
              startReply(m.msg);
            }}
          >
            {ms('reply')}
          </button>
        )}
        {text !== null && (
          <button
            type="button"
            role="menuitem"
            class="msg-menu-item plain"
            onClick={() => {
              closeMenu(false);
              void copyText(text).then((ok) => toast(ok ? t('common.copied') : t('on.err.generic')));
            }}
          >
            {ms('copy')}
          </button>
        )}
        {fwd && (
          <button
            type="button"
            role="menuitem"
            class="msg-menu-item plain"
            onClick={() => {
              closeMenu(false);
              if (!forwardFits(m.msg)) {
                toast(ms('fwdTooLong'));
                return;
              }
              void import('./forward').then((f) => f.openForward([m.msg], m.opener));
            }}
          >
            {ms('forward')}
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          class="msg-menu-item plain"
          onClick={() => {
            closeMenu(false);
            startSelect(m.msg);
            if (m.focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(`.msg[data-cmid="${m.msg.clientMsgId}"] .sel-check`)?.focus({ preventScroll: true }));
          }}
        >
          {ms('select')}
        </button>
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
    </div>
  );
}

