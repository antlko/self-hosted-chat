import type { MessageView } from '../../engine';
import { timeOf } from '../../app/format';
import { t } from '../../i18n';
import { avatarColor } from '../../ui/Avatar';
import { bubbleKinds } from '../../ui/extensions';
import { memo } from '../../ui/memo';
import { Ticks } from './Ticks';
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

function BubbleView({ msg, first, last, fresh, sender }: BubbleProps) {
  const failed = !!msg.outgoing && (msg.status === 'failed' || !!msg.failure);
  const status = failed ? 'failed' : msg.outgoing ? (msg.status ?? 'sent') : null;
  const cls = `msg ${msg.outgoing ? 'out' : 'in'}${first ? ' first' : ''}${last ? ' last' : ''}${fresh ? ' fresh' : ''}${failed ? ' failed' : ''}`;
  return (
    <div class={cls} data-state={msg.state} data-seq={msg.seq ?? ''}>
      <div class="bubble" {...(failed ? { 'data-retry': msg.clientMsgId, role: 'button', tabIndex: 0, 'aria-label': t('tick.failed') } : {})}>
        {sender && (
          <div class="sender" style={{ color: avatarColor(msg.senderUserId) }}>
            <bdi>{sender}</bdi>
          </div>
        )}
        <span class="text">{body(msg)}</span>
        <span class="meta">
          <time dateTime={new Date(msg.ts).toISOString()}>{timeOf(msg.ts)}</time>
          {status && <Ticks status={status} />}
        </span>
      </div>
    </div>
  );
}

export function sameMessage(a: MessageView, b: MessageView): boolean {
  if (a === b) return true;
  if (a.key !== b.key || a.state !== b.state || a.status !== b.status || a.failure !== b.failure || a.ts !== b.ts || a.reason !== b.reason) return false;
  const ta = (a.body as { text?: string } | null)?.text;
  const tb = (b.body as { text?: string } | null)?.text;
  return ta === tb && a.kind === b.kind;
}

export const Bubble = memo(BubbleView, (a, b) => a.first === b.first && a.last === b.last && a.fresh === b.fresh && a.sender === b.sender && a.locale === b.locale && sameMessage(a.msg, b.msg));
