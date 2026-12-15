import { useState } from 'preact/hooks';
import type { MessageView } from '../../engine';
import { timeOf } from '../../app/format';
import { t } from '../../i18n';
import { avatarColor } from '../../ui/Avatar';
import { bubbleKinds } from '../../ui/extensions';
import { IconCheck, IconHeart } from '../../ui/Icons';
import { memo } from '../../ui/memo';
import { PinMark } from './PinMark';
import { FwdHeader, QuoteBlock, extrasOf } from './Quote';
import { Ticks } from './Ticks';
import { canAct, menu, useBubbleGestures } from './actions';
import { Chips } from './Chips';
import { closePicker, closePickerSoon, myEmoji, openPicker, picker, react, reactionSig } from './reactions';
import { isPicked, isSelecting } from './selection';
import { ms } from './strings';
import { linkify } from './linkify';

export interface BubbleProps {
  msg: MessageView;
  first: boolean;
  last: boolean;
  fresh: boolean;
  /** Sender name shown above the first incoming message of a run (group chats). */
  sender: string | null;
  locale: string;
}

function Text({ text }: { text: string }) {
  const segs = linkify(text);
  return (
    <>
      {segs.map((s, i) =>
        typeof s === 'string' ? (
          s
        ) : (
          <a key={i} href={s.href} target="_blank" rel="noopener noreferrer">
            <bdi>{s.text}</bdi>
          </a>
        ),
      )}
    </>
  );
}

/** A text longer than this (characters) or with more lines is shown clamped, with a toggle. */
export const COLLAPSE_CHARS = 1500;
export const COLLAPSE_LINES = 25;
export function isLongText(text: string): boolean {
  if (text.length > COLLAPSE_CHARS) return true;
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) if (++n > COLLAPSE_LINES) return true;
  return false;
}

/**
 * The clamp is CSS only (max height + overflow hidden): the whole text stays in the DOM, so selection, copy and find-in-page see all of it.
 * The list's ResizeObserver re-pins / re-anchors when the toggle changes the row height.
 */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span class={open ? 'clampable' : 'clampable clamped'} data-collapsed={open ? undefined : ''}>
        <Text text={text} />
      </span>
      <button
        type="button"
        class="more-toggle"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {ms(open ? 'showLess' : 'showMore')}
      </button>
    </>
  );
}

export function TextContent({ msg }: { msg: MessageView }) {
  const b = msg.body as { text?: string } | null;
  if (typeof b?.text !== 'string') return <span class="muted-text">{t('msg.unsupported')}</span>;
  return isLongText(b.text) ? <LongText text={b.text} /> : <Text text={b.text} />;
}
export function CallContent() {
  return <span class="muted-text">{t('msg.call')}</span>;
}
bubbleKinds.register('text', TextContent);
bubbleKinds.register('call', CallContent);

function body(m: MessageView) {
  if (m.state === 'pending-decrypt') return <span class="muted-text">{t('msg.waiting')}</span>;
  if (m.state === 'failed') return <span class="muted-text">{t('msg.cantRead')}</span>;
  const C = bubbleKinds.get(m.kind);
  return C ? <C msg={m} /> : <span class="muted-text" data-unsupported>{t('msg.unsupported')}</span>;
}

function Tombstone({ msg, first, last }: { msg: MessageView; first: boolean; last: boolean }) {
  const cls = `msg tomb ${msg.outgoing ? 'out' : 'in'}${first ? ' first' : ''}${last ? ' last' : ''}`;
  return (
    <div class={cls} data-state="ok" data-seq={msg.seq ?? ''} data-deleted="">
      <div class="bubble">
        <span class="text muted-text">{t('msg.deleted')}</span>
        <span class="meta">
          <time dateTime={new Date(msg.ts).toISOString()}>{timeOf(msg.ts)}</time>
        </span>
      </div>
    </div>
  );
}

function BubbleView({ msg, first, last, fresh, sender }: BubbleProps) {
  const act = canAct(msg);
  const selecting = isSelecting(msg.chatId); // selection mode: the row toggles (MessageList), no menu / swipe / long press
  const gestures = useBubbleGestures(msg, act && !selecting);
  if (msg.deleted) return <Tombstone msg={msg} first={first} last={last} />;
  const open = menu.value?.msg.key === msg.key;
  const rxOn = picker.value?.msg.clientMsgId === msg.clientMsgId;
  const failed = !!msg.outgoing && (msg.status === 'failed' || !!msg.failure);
  const status = failed ? 'failed' : msg.outgoing ? (msg.status ?? 'sent') : null;
  const cls = `msg ${msg.outgoing ? 'out' : 'in'}${first ? ' first' : ''}${last ? ' last' : ''}${fresh ? ' fresh' : ''}${failed ? ' failed' : ''}${open ? ' selected' : ''}${selecting && act && isPicked(msg.clientMsgId) ? ' picked' : ''}${rxOn ? ' rx-on' : ''}`;
  const ex = msg.state === 'ok' ? extrasOf(msg) : {};
  const heart = act && !selecting && !failed;
  return (
    <div class={cls} data-state={msg.state} data-seq={msg.seq ?? ''} data-cmid={msg.clientMsgId}>
      {selecting && act && (
        <button type="button" class="sel-check" role="checkbox" aria-checked={isPicked(msg.clientMsgId)} aria-label={ms('selMessage')}>
          <IconCheck />
        </button>
      )}
      <div
        class={act ? 'bubble can-act' : 'bubble'}
        {...gestures}
        {...(failed ? { 'data-retry': msg.clientMsgId, role: 'button', tabIndex: 0, 'aria-label': t('tick.failed') } : act && !selecting ? { tabIndex: 0, 'aria-haspopup': 'menu' } : {})}
      >
        {sender && (
          <div class="sender" style={{ color: avatarColor(msg.senderUserId) }}>
            <bdi>{sender}</bdi>
          </div>
        )}
        {ex.fwd && <FwdHeader name={ex.fwd.name} />}
        {ex.reply && <QuoteBlock chatId={msg.chatId} reply={ex.reply} />}
        <span class="text">{body(msg)}</span>
        <span class="meta">
          <PinMark chatId={msg.chatId} id={msg.clientMsgId} />
          <time dateTime={new Date(msg.ts).toISOString()}>{timeOf(msg.ts)}</time>
          {status && <Ticks status={status} />}
        </span>
        {heart && (
          <button
            type="button"
            class={`rx-heart${myEmoji(msg) === '\u2764\uFE0F' ? ' mine' : ''}`}
            aria-label={ms('rxReact')}
            onPointerEnter={(e) => e.pointerType === 'mouse' && openPicker(msg, e.currentTarget as HTMLElement)}
            onPointerLeave={(e) => e.pointerType === 'mouse' && closePickerSoon()}
            onClick={(e) => {
              e.stopPropagation();
              closePicker();
              react(msg, '\u2764\uFE0F');
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                openPicker(msg, e.currentTarget as HTMLElement, true);
              }
            }}
          >
            <IconHeart />
          </button>
        )}
      </div>
      {msg.reactions?.length ? <Chips msg={msg} /> : null}
    </div>
  );
}

export function sameMessage(a: MessageView, b: MessageView): boolean {
  if (a === b) return true;
  if (reactionSig(a) !== reactionSig(b)) return false;
  if (a.key !== b.key || a.state !== b.state || a.status !== b.status || a.failure !== b.failure || a.ts !== b.ts || a.reason !== b.reason || a.deleted !== b.deleted) return false;
  const ta = (a.body as { text?: string } | null)?.text;
  const tb = (b.body as { text?: string } | null)?.text;
  const ea = extrasOf(a);
  const eb = extrasOf(b);
  if (ea.reply?.id !== eb.reply?.id || ea.reply?.from !== eb.reply?.from || ea.fwd?.name !== eb.fwd?.name) return false;
  return ta === tb && a.kind === b.kind;
}

export const Bubble = memo(BubbleView, (a, b) => a.first === b.first && a.last === b.last && a.fresh === b.fresh && a.sender === b.sender && a.locale === b.locale && sameMessage(a.msg, b.msg));
