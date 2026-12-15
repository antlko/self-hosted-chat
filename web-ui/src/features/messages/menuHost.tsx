/**
 * The parts of message actions that are only needed once the user opens the menu or a dialog (loaded on demand to keep the initial bundle small):
 * the menu itself, Copy, the delete dialog (one message or a whole selection) and the batch forward / delete entry points of selection mode.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { type MessageView, PINNABLE, REACTIONS, mediaIdsOf } from '../../engine';
import { t } from '../../i18n';
import { Dialog, DialogAction } from '../../ui/Dialog';
import { ds } from '../../ui/dialogStrings';
import { IconCopy, IconEyeOff, IconForward, IconPin, IconReply, IconSelect, IconTrash, IconUnpin } from '../../ui/Icons';
import { MenuScrim } from '../../ui/MenuScrim';
import { usePresence } from '../../ui/motion';
import { openOverlay } from '../../ui/overlays';
import { queueBlobDeletes } from '../media/blobDelete';
import '../pins/pins.css';
import './menu.css';
import { ps } from '../pins/strings';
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
  const run = async (forEveryone: boolean) => {
    setBusy(true);
    try {
      const chatId = msgs[0]!.chatId;
      const ids = msgs.map((m) => m.clientMsgId);
      const rs = forEveryone ? await engine.deleteMessagesForEveryone(chatId, ids) : await engine.deleteMessagesForMe(chatId, ids);
      if (!rs.length || rs.some((r) => r.outcome !== 'deleted' && r.outcome !== 'not-found')) throw new Error('refused');
      // best effort: the uploader asks the server to drop the encrypted blobs too; failure changes nothing
      if (forEveryone) queueBlobDeletes(msgs.flatMap((m) => mediaIdsOf(m.body)));
      close();
      onDone?.();
    } catch {
      toast(t('msg.del.fail'));
      setBusy(false);
    }
  };
  const many = msgs.length > 1;
  const hasMedia = everyone && msgs.some((m) => mediaIdsOf(m.body).length > 0);
  return (
    <Dialog
      tone="danger"
      icon={<IconTrash />}
      title={many ? ms('delTitleN', { n: msgs.length }) : t('msg.del.title')}
      description={everyone ? ds(many ? 'delDescEveryoneN' : 'delDescEveryone') : ds(many ? 'delDescMeN' : 'delDescMe')}
      hint={many ? ds('selected', { n: msgs.length }) : undefined}
      note={hasMedia ? ds('delMedia') : undefined}
      busy={busy}
      onCancel={close}
    >
      {everyone ? (
        <>
          <DialogAction tone="danger" icon={<IconTrash />} label={t('msg.del.everyone')} sub={ds('delEveryoneSub')} disabled={busy} onClick={() => void run(true)} />
          <DialogAction icon={<IconEyeOff />} label={t('msg.del.onlyMe')} sub={ds('delOnlyMeSub')} disabled={busy} onClick={() => void run(false)} />
        </>
      ) : (
        <DialogAction tone="danger" icon={<IconEyeOff />} label={t('msg.del.me')} sub={ds('delMeSub')} disabled={busy} onClick={() => void run(false)} />
      )}
    </Dialog>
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
const MENU_W = 248;
const ITEM_H = 40; // a 38 px row + the 2 px gap
/** Height of the reaction row above the action list (44 px + the 8 px gap): added to the clamp height. */
const TOP_ROW_H = 52;
/** The hairline above Delete: 1 px line + 2 x 4 px margin, minus the list gap it replaces. */
const SEP_H = 9;

/** Pin / Unpin is offered on a sequenced, not deleted text / photo / file / voice message of an active chat. */
const canPin = (m: MessageView): boolean => m.seq !== null && m.state === 'ok' && !m.deleted && PINNABLE.has(m.kind as never) && engine.getChat(m.chatId)?.state === 'active';

export function MessageMenuHost() {
  const m = menu.value;
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(m); // the menu that was open last: drawn while it animates out
  if (m) last.current = m;
  const pres = usePresence(!!m, 120);
  useLayoutEffect(() => {
    // the menu is only a picture while it animates out: it must not keep the focus (a later focus restore would land on a vanishing item)
    const f = document.activeElement as HTMLElement | null;
    if (!m && f && ref.current?.contains(f)) f.blur();
  }, [m]);
  const [, bump] = useState(0);
  const [pinned, setPinned] = useState<boolean | null>(null); // null: not known yet (the item appears once the pin state is read)
  const pinLive = !!m && canPin(m.msg);
  const pinTarget = m?.msg.clientMsgId;
  useEffect(() => {
    if (!m) return; // closing: keep the last state so the exit animation shows the same rows
    setPinned(null);
    if (!pinLive) return;
    let live = true;
    void import('../pins/sync').then((s) => s.load(m.msg.chatId)).then((l) => live && setPinned(l.ids.has(m.msg.clientMsgId)), () => undefined);
    return () => {
      live = false;
    };
  }, [pinTarget, pinLive]);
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
  const closing = !m;
  const shown = m ?? last.current;
  if (!pres.mounted || !shown) return null;
  const pinnable = canPin(shown.msg);
  const text = textOf(shown.msg);
  const reply = canReplyIn(shown.msg.chatId);
  const fwd = forwardable(shown.msg);
  const count = (reply ? 1 : 0) + (text !== null ? 1 : 0) + (fwd ? 1 : 0) + (pinnable ? 1 : 0) + 2;
  const h = count * ITEM_H + 12 + TOP_ROW_H + SEP_H;
  const vw = innerWidth;
  const vh = Math.min(innerHeight, vv()?.height ?? innerHeight); // with the keyboard open the menu stays above it
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  const M = 12; // viewport margin
  const GAP = 8; // between the menu and the bubble
  let left = clamp(shown.x + MENU_W + 8 > vw ? shown.x - MENU_W : shown.x, M, vw - MENU_W - M);
  let top = clamp(shown.y + h + 8 > vh ? shown.y - h : shown.y, M, vh - h - M);
  // the menu never covers the bubble it belongs to (also when it opened at the pointer: right click): below it when that fits, else above it
  const a = shown.anchor ?? shown.target;
  if (a) {
    // anchored (touch, keyboard): on the bubble's side (own messages right, received left); at the pointer: horizontally where the pointer is
    if (shown.anchor) left = clamp(shown.msg.outgoing ? a.right - MENU_W : a.left, M, vw - MENU_W - M);
    if (a.bottom + GAP + h + M <= vh) top = a.bottom + GAP;
    else if (a.top - GAP - h >= M) top = a.top - GAP - h;
    else if (shown.anchor) top = clamp(vh - h - M, M, vh - h - M); // a bubble as tall as the screen: bottom edge of the viewport
  }
  // grow from the corner nearest to what the menu belongs to (the bubble edge it hangs off, or the pointer)
  const refX = shown.anchor ? (shown.msg.outgoing ? a!.right : a!.left) : shown.x;
  const refY = a ? (top >= a.bottom ? a.bottom : a.top) : shown.y;
  const origin = `${clamp(refX - left, 0, MENU_W)}px ${clamp(refY - top, 0, h)}px`;
  const items = (sel: string) => [...(ref.current?.querySelectorAll<HTMLElement>(sel) ?? [])];
  return (
    <>
      <MenuScrim rect={shown.target} phase={pres.phase} />
      <div
        ref={ref}
        class={`msg-menu rm-fade${shown.msg.outgoing ? ' out' : ''}`}
        data-phase={pres.phase}
        onAnimationEnd={pres.onAnimationEnd}
        // while it animates out the menu is no longer a menu: no role (not announced, not found), not focusable
        {...(closing ? ({ 'aria-hidden': 'true', inert: '' } as object) : { role: 'menu', 'aria-label': t('msg.actions') })}
        style={{ left: `${left}px`, top: `${top}px`, transformOrigin: origin }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeMenu(true);
          } else if (e.key === 'Tab') closeMenu(false);
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
            // two "rows": the reactions (one stop, the chosen / first emoji) and then every action; Left / Right move inside the reactions
            e.preventDefault();
            const rows = [...(ref.current?.querySelectorAll<HTMLElement>('.msg-menu-list [role="menuitem"]') ?? [])];
            const rx = ref.current?.querySelector<HTMLElement>('.msg-menu-react .rx-pick.mine') ?? ref.current?.querySelector<HTMLElement>('.msg-menu-react .rx-pick');
            const stops = rx ? [rx, ...rows] : rows;
            const cur = document.activeElement as HTMLElement | null;
            const i = cur?.closest('.msg-menu-react') ? 0 : rows.indexOf(cur as HTMLElement) + (rx ? 1 : 0);
            const n = stops.length;
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
            stops[next]?.focus();
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            const picks = items('.msg-menu-react .rx-pick');
            const i = picks.indexOf(document.activeElement as HTMLElement);
            if (i < 0) return;
            e.preventDefault();
            const rtl = getComputedStyle(ref.current!).direction === 'rtl';
            const step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
            picks[(i + step + picks.length) % picks.length]?.focus();
          }
        }}
      >
        <div class="msg-menu-react" role="group" aria-label={ms('rxList')}>
          {REACTIONS.map((e, i) => (
            <button
              key={e}
              style={`--i:${i}`}
              type="button"
              role="menuitemcheckbox"
              class={`rx-pick${e === myEmoji(shown.msg) ? ' mine' : ''}`}
              aria-checked={e === myEmoji(shown.msg)}
              aria-label={ms('rxWith', { e })}
              onClick={() => {
                closeMenu(false);
                react(shown.msg, e);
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
                startReply(shown.msg);
              }}
            >
              <IconReply />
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
              <IconCopy />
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
                if (!forwardFits(shown.msg)) {
                  toast(ms('fwdTooLong'));
                  return;
                }
                void import('./forward').then((f) => f.openForward([shown.msg], shown.opener));
              }}
            >
              <IconForward />
              {ms('forward')}
            </button>
          )}
          {pinnable && pinned === null && (
            <div class="msg-menu-item-ph" aria-hidden="true">
              <i />
              <i />
            </div>
          )}
          {pinnable && pinned !== null && (
            <button
              type="button"
              role="menuitem"
              class="msg-menu-item plain"
              onClick={() => {
                closeMenu(false);
                const msg = shown.msg;
                void import('../pins/sync').then((s) =>
                  s.pin(msg.chatId, { clientMsgId: msg.clientMsgId, seq: msg.seq, senderUserId: msg.senderUserId, kind: msg.kind, deleted: msg.deleted }, !pinned).then((r) => {
                    if (!r.ok) toast(r.error === 'LIMIT' ? ps('limit') : ps('err'));
                  }),
                );
              }}
            >
              {pinned ? <IconUnpin /> : <IconPin />}
              {pinned ? ps('unpin') : ps('pin')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            class="msg-menu-item plain"
            onClick={() => {
              closeMenu(false);
              startSelect(shown.msg);
              if (shown.focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(`.msg[data-cmid="${shown.msg.clientMsgId}"] .sel-check`)?.focus({ preventScroll: true }));
            }}
          >
            <IconSelect />
            {ms('select')}
          </button>
          <div class="msg-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            class="msg-menu-item danger"
            onClick={() => {
              closeMenu(false);
              openDeleteDialog(shown.msg, shown.opener);
            }}
          >
            <IconTrash />
            {t('msg.delete')}
          </button>
        </div>
      </div>
    </>
  );
}

