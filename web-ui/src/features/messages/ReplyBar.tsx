import { IconClose } from '../../ui/Icons';
import './reply.css';
import { clearReply, replyOf } from './reply';
import { ms } from './strings';

/** Quoted name + one-line snippet above the message field, with a cancel button. State: `replyOf(chatId)` (survives chat switches). */
export function ReplyBar({ chatId }: { chatId: string }) {
  const r = replyOf(chatId);
  if (!r) return null;
  return (
    <div class="reply-bar" role="group" aria-label={ms('replyTo', { name: r.name })}>
      <div class="reply-bar-text">
        <span class="reply-bar-name">
          <bdi>{ms('replyTo', { name: r.name })}</bdi>
        </span>
        <span class="reply-bar-snippet">
          <bdi>{r.snippet || ' '}</bdi>
        </span>
      </div>
      <button type="button" class="icon-btn" aria-label={ms('cancelReply')} onClick={() => clearReply(chatId)}>
        <IconClose />
      </button>
    </div>
  );
}
