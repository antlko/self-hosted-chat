import type { ComponentChildren } from 'preact';
import type { MessageView, WallpaperBody } from '../../engine';
import { isShareable, retry, senderLabel } from './sync';
import { wp } from './strings';

/** Pieces of a "{name} ..." template around the name (the name itself goes in a <bdi>). */
const split = (tpl: string): [string, string] => {
  const i = tpl.indexOf('{name}');
  return [tpl.slice(0, i), tpl.slice(i + 6)];
};

/**
 * The service line of a shared chat background change (ADR-007): centred like a day separator, not a bubble. Inert: no menu, reaction, selection
 * or focus (only the "Not sent. Tap to retry" button of my own refused change). Direct chats only; anything else renders nothing.
 */
export function WallpaperNote({ msg }: { msg: MessageView }) {
  const b = msg.body as WallpaperBody | null;
  if (!b || b.t !== 'wallpaper' || !isShareable(msg.chatId)) return null;
  const who = senderLabel(msg.chatId, msg.senderUserId);
  const reset = b.kind === 'none';
  let text: ComponentChildren;
  if (who === null) text = wp(reset ? 'noteResetMe' : 'noteMe');
  else {
    const [pre, post] = split(wp(reset ? 'noteResetBy' : 'noteBy'));
    text = (
      <>
        {pre}
        <bdi>{who || wp('noteUnknown')}</bdi>
        {post}
      </>
    );
  }
  const failed = msg.seq === null && msg.status === 'failed';
  const sending = msg.seq === null && !failed;
  return (
    <div class={`wp-line${sending ? ' sending' : ''}`} data-testid="wp-line">
      <span>
        {text}
        {sending && <em class="wp-line-state"> · {wp('noteSending')}</em>}
      </span>
      {failed && (
        <button type="button" class="wp-line-retry" onClick={() => void retry(msg.chatId)}>
          {wp('noteFailed')}
        </button>
      )}
    </div>
  );
}
