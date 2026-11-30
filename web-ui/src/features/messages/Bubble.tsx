import type { MessageView } from '../../engine';
import { timeOf } from '../../app/format';
import { t } from '../../i18n';
import { avatarColor } from '../../ui/Avatar';
import { bubbleKinds } from '../../ui/extensions';
import { IconMore } from '../../ui/Icons';
import { memo } from '../../ui/memo';
import { FwdHeader, QuoteBlock, extrasOf } from './Quote';
import { Ticks } from './Ticks';
import { canAct, closeMenu, menu, openMenu, useBubbleGestures } from './actions';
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

export function TextContent({ msg }: { msg: MessageView }) {
  const b = msg.body as { text?: string } | null;
  return typeof b?.text === 'string' ? <Text text={b.text} /> : <span class="muted-text">{t('msg.unsupported')}</span>;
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
  const gestures = useBubbleGestures(msg, act);
  if (msg.deleted) return <Tombstone msg={msg} first={first} last={last} />;
  const open = menu.value?.msg.key === msg.key;
  const failed = !!msg.outgoing && (msg.status === 'failed' || !!msg.failure);
  const status = failed ? 'failed' : msg.outgoing ? (msg.status ?? 'sent') : null;
  const cls = `msg ${msg.outgoing ? 'out' : 'in'}${first ? ' first' : ''}${last ? ' last' : ''}${fresh ? ' fresh' : ''}${failed ? ' failed' : ''}${open ? ' selected' : ''}`;
  const ex = msg.state === 'ok' ? extrasOf(msg) : {};
  return (
    <div class={cls} data-state={msg.state} data-seq={msg.seq ?? ''} data-cmid={msg.clientMsgId}>
      <div class={act ? 'bubble can-act' : 'bubble'} {...gestures} {...(failed ? { 'data-retry': msg.clientMsgId, role: 'button', tabIndex: 0, 'aria-label': t('tick.failed') } : {})}>
        {sender && (
          <div class="sender" style={{ color: avatarColor(msg.senderUserId) }}>
            <bdi>{sender}</bdi>
          </div>
        )}
        {ex.fwd && <FwdHeader name={ex.fwd.name} />}
        {ex.reply && <QuoteBlock chatId={msg.chatId} reply={ex.reply} />}
        <span class="text">{body(msg)}</span>
        <span class="meta">
          <time dateTime={new Date(msg.ts).toISOString()}>{timeOf(msg.ts)}</time>
          {status && <Ticks status={status} />}
        </span>
      </div>
      {act && (
        <button
          type="button"
          class="msg-more"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('msg.actions')}
          onClick={(e) => {
            if (open) return closeMenu(true);
            const b = e.currentTarget as HTMLElement;
            const r = b.getBoundingClientRect();
            openMenu(msg, { x: msg.outgoing ? r.right - 220 : r.left, y: r.bottom }, b);
          }}
        >
          <IconMore />
        </button>
      )}
    </div>
  );
}

export function sameMessage(a: MessageView, b: MessageView): boolean {
  if (a === b) return true;
  if (a.key !== b.key || a.state !== b.state || a.status !== b.status || a.failure !== b.failure || a.ts !== b.ts || a.reason !== b.reason || a.deleted !== b.deleted) return false;
  const ta = (a.body as { text?: string } | null)?.text;
  const tb = (b.body as { text?: string } | null)?.text;
  const ea = extrasOf(a);
  const eb = extrasOf(b);
  if (ea.reply?.id !== eb.reply?.id || ea.reply?.from !== eb.reply?.from || ea.fwd?.name !== eb.fwd?.name) return false;
  return ta === tb && a.kind === b.kind;
}

export const Bubble = memo(BubbleView, (a, b) => a.first === b.first && a.last === b.last && a.fresh === b.fresh && a.sender === b.sender && a.locale === b.locale && sameMessage(a.msg, b.msg));
