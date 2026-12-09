import type { MessageView } from '../../engine';
import { ct } from './strings';
import { fmtDuration, outcomeOf } from './log';
import { IconPhone, IconVideo } from './icons';

/** History entry of a call: "Voice call", "Missed call", "No answer", "Declined", "Busy", duration. */
export function CallBubble({ msg }: { msg: MessageView }) {
  const video = (msg.body as { video?: boolean } | null)?.video === true;
  const id = (msg.body as { callId?: string } | null)?.callId;
  const o = id ? outcomeOf(id) : undefined;
  let text = ct(video ? 'video' : 'audio');
  let bad = false;
  if (o) {
    if (o.r === 'missed' && !msg.outgoing) {
      text = ct('missed');
      bad = true;
    } else if (o.r === 'noanswer') text = ct('noanswer');
    else if (o.r === 'declined') text = ct('declined');
    else if (o.r === 'busy') text = ct('busy');
    else if ((o.r === 'hangup' || o.r === 'failed') && o.d > 0) text = `${text} · ${fmtDuration(o.d)}`;
  }
  const open = (): void => {
    if (id) void import('./CallInfo').then((m) => m.openCallInfo({ chatId: msg.chatId, callId: id, video, outgoing: msg.outgoing })).catch(() => undefined);
  };
  const Icon = video ? IconVideo : IconPhone;
  return (
    <span
      class="call-bubble"
      role="button"
      tabIndex={0}
      aria-label={`${text}. ${ct('details')}`}
      title={ct('details')}
      data-outcome={o?.r ?? ''}
      style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: bad ? 'var(--danger)' : undefined }}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
    >
      <Icon width={20} height={20} />
      <span>{text}</span>
      <span aria-hidden="true" style={{ opacity: 0.45 }}>
        ›
      </span>
    </span>
  );
}
