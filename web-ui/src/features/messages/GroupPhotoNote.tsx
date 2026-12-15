import type { MessageView } from '../../engine';
import { t } from '../../i18n';
import { nameInChat } from './reply';

/**
 * The service line "X changed the group photo" (PROTOCOL.md 5h): centred like a day separator, not a bubble; inert (no menu, reaction or selection).
 * The sender is the envelope's authenticated sender; my own change reads "You changed the group photo".
 */
export function GroupPhotoNote({ msg }: { msg: MessageView }) {
  if (msg.kind !== 'gphoto') return null;
  const text = msg.outgoing
    ? t('msg.gphotoMine')
    : t('msg.gphotoBy', { name: '\u0000' })
        .split('\u0000')
        .flatMap((p, i) => (i === 0 ? [p] : [<bdi key="n">{nameInChat(msg.chatId, msg.senderUserId)}</bdi>, p]));
  return (
    <div class={`gp-line${msg.seq === null ? ' sending' : ''}`} data-testid="gphoto-line">
      <span>{text}</span>
    </div>
  );
}
